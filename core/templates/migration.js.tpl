export async function up() {
  await Schema.create('{table}', table => {
    table.increments();
    // table.string('column');
    // table.timestamps();
  });
}

export async function down() {
  await Schema.dropIfExists('{table}');
}