// Usage: npx tsx scripts/set-default-library.ts <user-pool-id> <table-name>
// One-off, safe to re-run: gives every existing user (or their link's owner) the Palatine library
// if they haven't chosen one. Users created after the library picker shipped are left alone only
// if they have chosen; otherwise run this right after deploy, before inviting anyone new.
import { DynamoRepo } from '../backend/src/lib/db.js';
import { dataOwner } from '../backend/src/lib/links.js';
import { CognitoUserDirectory } from '../backend/src/lib/users.js';

const [poolId, table] = process.argv.slice(2);
if (!poolId || !table) {
  console.error('Usage: set-default-library.ts <user-pool-id> <table-name>');
  process.exit(1);
}
process.env.AWS_REGION ??= 'us-east-1';
const repo = new DynamoRepo(table);
const owners = new Set<string>();
for (const u of await new CognitoUserDirectory(poolId).list()) {
  owners.add(await dataOwner(repo, u.sub));
}
let updated = 0;
for (const owner of owners) {
  if (await repo.getLibrary(owner)) continue;
  await repo.putLibrary(owner, 'palatinelibrary');
  updated++;
}
console.log(`Set Palatine for ${updated} of ${owners.size} card owner(s).`);
