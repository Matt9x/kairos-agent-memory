import { createHash } from 'node:crypto';

// Labels are fixed independently of the memory core. Same ten candidates in every row.
export const seed = 'kairos-paired-budget/v1';
export const query = 'Which test instructions apply?';
export const labels = {
  stale: ['qa-a', 'qa-b', 'qa-c', 'qa-d', 'qa-e', 'qa-f'],
  targets: ['tests', 'coverage', 'report'],
  unrelated: ['room'],
};

function permute(values, tag) {
  const key = id => createHash('sha256').update([seed, tag, id].join(':')).digest('hex');
  return values.map(id => [key(id), id]).sort().map(([, id]) => id);
}

// 1 = eligible, 0 = stale. The dispersed arm has no adjacent 1s or run of three 0s.
const masks = Array.from({ length: 2 ** 10 }, (_, n) => n.toString(2).padStart(10, '0'))
  .filter(mask => mask.split('1').length === 5 && !mask.includes('000') && !mask.includes('11'));

export function pairs() {
  const spread = permute(masks, 'spread').slice(0, 7);
  return spread.flatMap((mask, block) => {
    const headSlot = block + 1;
    const front = '0'.repeat(block) + '1' + '0'.repeat(6 - block) + '111';
    const stale = permute(labels.stale, 'stale-' + headSlot);
    const targets = permute(labels.targets, 'target-' + headSlot);
    return [1, 2, 3, 4].map(roomSlot => {
      const live = [...targets];
      live.splice(roomSlot - 1, 0, ...labels.unrelated);
      function place(pattern) {
        let i = 0, j = 0;
        return [...pattern].map(bit => bit === '1' ? live[i++] : stale[j++]);
      }
      return { headSlot, roomSlot, front: place(front), spread: place(mask) };
    });
  });
}
