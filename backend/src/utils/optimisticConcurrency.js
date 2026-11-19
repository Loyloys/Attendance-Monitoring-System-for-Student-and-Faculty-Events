import mongoose from 'mongoose';
import { ConflictError, ValidationError } from './errors.js';

export const STALE_WRITE_MESSAGE = 'This record was changed by another user. Reload and review the latest data before saving again.';
let transactionAdapters = null;

export function assertRevision(document, expectedRevision) {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
    throw new ValidationError({ revision: 'Reload this record before saving so its current revision can be checked.' });
  }
  const currentRevision = Number.isSafeInteger(document.revision) ? document.revision : 0;
  if (currentRevision !== expectedRevision) throw new ConflictError(STALE_WRITE_MESSAGE);
}

export function revisionCondition(expectedRevision) {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
    throw new ValidationError({ revision: 'Reload this record before saving so its current revision can be checked.' });
  }
  return expectedRevision === 0
    ? { $or: [{ revision: 0 }, { revision: { $exists: false } }] }
    : { revision: expectedRevision };
}

export async function updateOneWithRevision(model, id, expectedRevision, update, options = {}) {
  const result = await model.updateOne(
    { _id: id, ...revisionCondition(expectedRevision) },
    update,
    options,
  );
  if (result.matchedCount !== 1) throw new ConflictError(STALE_WRITE_MESSAGE);
  return result;
}

export async function deleteOneWithRevision(model, id, expectedRevision, options = {}) {
  const result = await model.deleteOne(
    { _id: id, ...revisionCondition(expectedRevision) },
    options,
  );
  if (result.deletedCount !== 1) throw new ConflictError(STALE_WRITE_MESSAGE);
  return result;
}

export async function saveWithRevision(document, expectedRevision, options = {}) {
  assertRevision(document, expectedRevision);
  if (document.revision == null) {
    const initialized = await document.constructor.updateOne(
      { _id: document._id, revision: { $exists: false } },
      { $set: { revision: 0 } },
      options.session ? { session: options.session } : {},
    );
    if (initialized.matchedCount !== 1) throw new ConflictError(STALE_WRITE_MESSAGE);
    document.revision = 0;
  }
  try {
    await document.save(options);
  } catch (error) {
    if (error?.name === 'VersionError') throw new ConflictError(STALE_WRITE_MESSAGE);
    throw error;
  }
  return document;
}

export async function withOptionalTransaction(work, fallback) {
  const hello = transactionAdapters
    ? await transactionAdapters.hello()
    : await mongoose.connection.db.admin().command({ hello: 1 });
  if (!hello.setName && hello.msg !== 'isdbgrid') return fallback();

  const session = transactionAdapters
    ? await transactionAdapters.startSession()
    : await mongoose.startSession();
  try {
    session.startTransaction();
    const result = await work(session);
    await session.commitTransaction();
    return result;
  } catch (error) {
    if (session.inTransaction()) await session.abortTransaction();
    throw error;
  } finally {
    await session.endSession();
  }
}

export function __setTransactionAdaptersForTests(adapters) {
  transactionAdapters = adapters;
}

export function __resetTransactionAdaptersForTests() {
  transactionAdapters = null;
}
