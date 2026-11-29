function safeErrorSummary(error) {
  const errorName = error instanceof Error && /^[A-Za-z][A-Za-z0-9]{0,40}$/.test(error.name)
    ? error.name
    : 'Error';
  const errorCode = Number.isSafeInteger(error?.code) ? error.code : undefined;
  return { errorName, ...(errorCode === undefined ? {} : { errorCode }) };
}

export async function runScheduledTask(taskName, task, logger = console.error) {
  try {
    await task();
    return true;
  } catch (error) {
    logger(JSON.stringify({
      event: 'scheduled_task_failure',
      task: taskName,
      ...safeErrorSummary(error),
    }));
    return false;
  }
}
