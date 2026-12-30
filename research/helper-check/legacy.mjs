// Read-only compatibility entry for the unchanged historical pilot after moving the directories.
import assert from 'node:assert/strict';
import {mount,load} from './paths.mjs';
const [name,cache,extra]=process.argv.slice(2);
assert.ok(['test','pilot','witness','verify'].includes(name)&&extra===undefined);
mount(cache);
await load(name);
