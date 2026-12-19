import { Factory } from 'dframework';
{modelImport}

export default class {name} extends Factory {
  static model = {modelName};

  definition(fake: unknown): Record<string, unknown> {
    return {
      // name: fake.name(),
      // email: fake.email()
    };
  }
}
