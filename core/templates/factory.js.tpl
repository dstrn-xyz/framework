import { Factory } from 'dframework';
{modelImport}

export default class {name} extends Factory {
  static model = {modelName};

  definition(fake) {
    return {
      // name: fake.name(),
      // email: fake.email()
    };
  }
}
