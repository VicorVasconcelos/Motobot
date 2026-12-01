import * as sqlite from 'node:sqlite';

export async function backupDatabase(database, destination) {
  if (typeof sqlite.backup === 'function') {
    return sqlite.backup(database, destination);
  }
  const escapedDestination = String(destination).replaceAll("'", "''");
  database.exec(`VACUUM INTO '${escapedDestination}'`);
}
