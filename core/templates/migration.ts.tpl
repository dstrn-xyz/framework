export async function up(): Promise<void> {
  await Schema.create('{table}', (table: any) => {
    table.increments();
    // table.string('column');
    // table.timestamps();
  });
}

export async function down(): Promise<void> {
  await Schema.dropIfExists('{table}');
}
