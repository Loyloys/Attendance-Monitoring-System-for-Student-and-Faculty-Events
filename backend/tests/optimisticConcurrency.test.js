import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import Event from '../src/models/Event.js';
import EventAttendance from '../src/models/EventAttendance.js';
import EvaluationForm from '../src/models/EvaluationForm.js';
import RevokedIdentifier from '../src/models/RevokedIdentifier.js';
import SignupRequest from '../src/models/SignupRequest.js';
import User from '../src/models/User.js';
import UserProfile from '../src/models/UserProfile.js';
import Venue from '../src/models/Venue.js';
import { approveSignupRequest } from '../src/services/adminService.js';
import { DEPARTMENTS } from '../src/utils/domain.js';
import {
  __resetTransactionAdaptersForTests,
  __setTransactionAdaptersForTests,
  assertRevision,
  deleteOneWithRevision,
  saveWithRevision,
  updateOneWithRevision,
  withOptionalTransaction,
} from '../src/utils/optimisticConcurrency.js';

afterEach(__resetTransactionAdaptersForTests);

test('editable records use Mongoose optimistic concurrency versions', () => {
  for (const model of [Event, EventAttendance, EvaluationForm, SignupRequest, User, UserProfile, Venue]) {
    assert.equal(model.schema.options.versionKey, 'revision', model.modelName);
    assert.equal(model.schema.options.optimisticConcurrency, true, model.modelName);
  }
});

test('two edits from one revision cannot silently overwrite one another', async () => {
  const stored = { revision: 0, value: 'original' };
  const loadSnapshot = () => ({
    revision: stored.revision,
    value: stored.value,
    async save() {
      if (this.revision !== stored.revision) {
        throw Object.assign(new Error('stale version'), { name: 'VersionError' });
      }
      stored.value = this.value;
      stored.revision += 1;
      this.revision = stored.revision;
    },
  });
  const first = loadSnapshot();
  const stale = loadSnapshot();
  first.value = 'first edit';
  stale.value = 'stale edit';

  await saveWithRevision(first, 0);
  await assert.rejects(saveWithRevision(stale, 0), (error) => {
    assert.equal(error.status, 409);
    assert.match(error.message, /changed by another user.*Reload and review/);
    return true;
  });
  assert.deepEqual(stored, { revision: 1, value: 'first edit' });
});

test('a stale or missing revision is rejected and a current revision succeeds', async () => {
  assert.throws(() => assertRevision({ revision: 3 }, 2), (error) => error.status === 409);
  assert.throws(() => assertRevision({ revision: 3 }, undefined), (error) => error.status === 400);

  const current = {
    revision: 4,
    async save() { this.revision += 1; },
  };
  await saveWithRevision(current, 4);
  assert.equal(current.revision, 5);
});

test('query-based updates and deletes compare-and-set the expected revision', async () => {
  let updateFilter;
  await updateOneWithRevision({
    async updateOne(filter) {
      updateFilter = filter;
      return { matchedCount: 1 };
    },
  }, 'legacy-record', 0, { $inc: { revision: 1 } });
  assert.deepEqual(updateFilter, {
    _id: 'legacy-record',
    $or: [{ revision: 0 }, { revision: { $exists: false } }],
  });

  await assert.rejects(updateOneWithRevision({
    async updateOne() { return { matchedCount: 0 }; },
  }, 'stale-record', 2, { $inc: { revision: 1 } }), (error) => error.status === 409);

  let deleteFilter;
  await deleteOneWithRevision({
    async deleteOne(filter) {
      deleteFilter = filter;
      return { deletedCount: 1 };
    },
  }, 'current-record', 4);
  assert.deepEqual(deleteFilter, { _id: 'current-record', revision: 4 });

  await assert.rejects(deleteOneWithRevision({
    async deleteOne() { return { deletedCount: 0 }; },
  }, 'stale-record', 4), (error) => error.status === 409);
});

test('legacy records are initialized once without permitting concurrent first edits', async () => {
  const stored = { value: 'original' };
  class LegacyRecord {
    constructor() {
      this._id = 'legacy-record';
      this.revision = undefined;
      this.value = stored.value;
    }

    static async updateOne(filter, update) {
      if (filter.revision.$exists !== false || Object.hasOwn(stored, 'revision')) {
        return { matchedCount: 0 };
      }
      stored.revision = update.$set.revision;
      return { matchedCount: 1 };
    }

    async save() {
      if (this.revision !== stored.revision) {
        throw Object.assign(new Error('stale version'), { name: 'VersionError' });
      }
      stored.value = this.value;
      stored.revision += 1;
    }
  }
  const first = new LegacyRecord();
  const stale = new LegacyRecord();
  first.value = 'first edit';
  stale.value = 'stale edit';

  await saveWithRevision(first, 0);
  await assert.rejects(saveWithRevision(stale, 0), (error) => error.status === 409);
  assert.deepEqual(stored, { revision: 1, value: 'first edit' });
});

test('a transaction failure aborts without invoking the standalone fallback', async () => {
  const state = { committed: false, staged: false, inTransaction: false };
  const session = {
    startTransaction() { state.inTransaction = true; },
    async commitTransaction() { throw new Error('transaction commit failed'); },
    async abortTransaction() { state.inTransaction = false; state.staged = false; },
    inTransaction() { return state.inTransaction; },
    async endSession() {},
  };
  let fallbackCalled = false;
  __setTransactionAdaptersForTests({
    hello: async () => ({ setName: 'test-rs' }),
    startSession: async () => session,
  });

  await assert.rejects(withOptionalTransaction(
    async () => { state.staged = true; },
    async () => { fallbackCalled = true; },
  ), /transaction commit failed/);

  assert.equal(state.staged, false);
  assert.equal(state.committed, false);
  assert.equal(fallbackCalled, false);
});

test('signup approval does not persist accounts before the transaction commits', async () => {
  const originals = {
    userCreate: User.create,
    profileCreate: UserProfile.create,
    userSave: User.prototype.save,
    profileSave: UserProfile.prototype.save,
    signupFindById: SignupRequest.findById,
    revokedExists: RevokedIdentifier.exists,
    userExists: User.exists,
  };
  const state = { inTransaction: false, stagedWrites: 0, outOfTransactionCreates: 0 };
  const signup = {
    _id: 'signup-request',
    revision: 0,
    status: 'pending',
    provider: 'google',
    googleSub: 'test-subject',
    googleEmail: 'student@example.edu',
    googleEmailNormalized: 'student@example.edu',
    displayName: 'Test Student',
    phone: '',
    save: async () => { signup.revision += 1; },
  };
  const session = {
    startTransaction() { state.inTransaction = true; },
    async commitTransaction() { throw new Error('test commit failure'); },
    async abortTransaction() { state.inTransaction = false; state.stagedWrites = 0; },
    inTransaction() { return state.inTransaction; },
    async endSession() {},
  };

  User.create = async (data) => {
    state.outOfTransactionCreates += 1;
    return new User(data);
  };
  UserProfile.create = async (data) => {
    state.outOfTransactionCreates += 1;
    return new UserProfile(data);
  };
  User.prototype.save = async function save(options = {}) {
    assert.equal(options.session, session);
    state.stagedWrites += 1;
    return this;
  };
  UserProfile.prototype.save = async function save(options = {}) {
    assert.equal(options.session, session);
    state.stagedWrites += 1;
    return this;
  };
  SignupRequest.findById = async () => signup;
  RevokedIdentifier.exists = async () => null;
  User.exists = async () => false;
  __setTransactionAdaptersForTests({
    hello: async () => ({ setName: 'test-rs' }),
    startSession: async () => session,
  });

  try {
    await assert.rejects(approveSignupRequest('signup-request', {
      revision: 0,
      accountId: 'TEST-ACCOUNT',
      department: DEPARTMENTS[0],
      role: 'Student',
    }), /test commit failure/);
    assert.equal(state.outOfTransactionCreates, 0);
    assert.equal(state.stagedWrites, 0);
  } finally {
    User.create = originals.userCreate;
    UserProfile.create = originals.profileCreate;
    User.prototype.save = originals.userSave;
    UserProfile.prototype.save = originals.profileSave;
    SignupRequest.findById = originals.signupFindById;
    RevokedIdentifier.exists = originals.revokedExists;
    User.exists = originals.userExists;
  }
});

test('standalone MongoDB uses the compensating fallback instead of assuming transactions', async () => {
  __setTransactionAdaptersForTests({
    hello: async () => ({ topologyVersion: {} }),
    startSession: async () => { throw new Error('must not start a session'); },
  });
  let fallbackCalled = false;
  const result = await withOptionalTransaction(
    async () => 'transaction',
    async () => { fallbackCalled = true; return 'fallback'; },
  );
  assert.equal(result, 'fallback');
  assert.equal(fallbackCalled, true);
});
