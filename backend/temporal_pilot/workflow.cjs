// Deterministic orchestration only. Mail, drafts, keys and account data stay outside history.
const {proxyActivities, defineSignal, setHandler, condition} = require('@temporalio/workflow');
const {reviewStep} = proxyActivities({
  startToCloseTimeout: '150s', scheduleToCloseTimeout: '170s',
  retry: {maximumAttempts: 1}
});
const resume = defineSignal('resumeAfterHandoff');

async function privateReview() {
  let continued = false;
  setHandler(resume, () => { continued = true; });
  const hold = count => ({state:'held', count});
  const lead = await reviewStep(0);
  if (lead.stop || lead.flagged || !lead.assigned) return hold(1);
  // The first worker is retired at this boundary. A second worker replays the
  // coordinator's receipt, then accepts a single, argument-free resume signal.
  if (!await condition(() => continued, '90s')) return hold(1);
  let flagged = false;
  for (let index=1; index<5; index++) {
    const step = await reviewStep(index);
    flagged ||= step.flagged;
    if (step.stop) return hold(index+1);
  }
  return flagged ? hold(5) : {state:'review', count:5};
}
module.exports = {privateReview};
