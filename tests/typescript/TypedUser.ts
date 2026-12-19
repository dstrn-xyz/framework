import { Model } from '@dstrn/framework';

interface TypedUserRow {
  id: number;
  name: string;
}

export default class TypedUser extends Model {
  static table = 'typed_users';
  static fillable: string[] = ['name'];

  declare id: number;
  declare name: string;

  label(prefix: string = 'user'): string {
    return `${prefix}:${this.name}`;
  }
}

export type { TypedUserRow };
