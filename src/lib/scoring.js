/**
 * Pure cricket scoring & prediction helpers.
 * No DB or network imports so they are fast and easy to unit-test.
 */

const BUCKETS = ['0-5', '6-10', '11+'];

function bucketForRuns(runs) {
  const value = Number(runs);
  if (!Number.isFinite(value) || value < 0) {
    throw new Error('Runs must be a non-negative number');
  }
  if (value <= 5) return '0-5';
  if (value <= 10) return '6-10';
  return '11+';
}

function scorePrediction(predictedBucket, actualRuns) {
  const actualBucket = bucketForRuns(actualRuns);
  const predictedIdx = BUCKETS.indexOf(predictedBucket);
  const actualIdx = BUCKETS.indexOf(actualBucket);

  if (predictedIdx === -1) {
    return { actualBucket, points: 0 };
  }
  const distance = Math.abs(predictedIdx - actualIdx);
  if (distance === 0) return { actualBucket, points: 10 };
  if (distance === 1) return { actualBucket, points: 3 };
  return { actualBucket, points: 0 };
}

function isValidBucket(bucket) {
  return BUCKETS.includes(bucket);
}

module.exports = {
  BUCKETS,
  bucketForRuns,
  scorePrediction,
  isValidBucket,
};
