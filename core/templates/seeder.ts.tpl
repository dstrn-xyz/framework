export async function run(): Promise<void> {
  await table('{tableName}').insert([
    // { email: '', password: '' }
  ]);
}
