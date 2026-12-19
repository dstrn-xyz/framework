import TypedUser from './TypedUser.ts';
import { Inflector } from '@dstrn/framework';

export function describeTypedUser(): Record<string, unknown> {
  const instance = new TypedUser({ name: 'ada' });
  return {
    table: TypedUser.table,
    fillable: TypedUser.fillable,
    label: instance.label(),
    name: instance.name,
    snake: Inflector.snakeCase('TypedUser'),
    modelBase: Object.getPrototypeOf(TypedUser)?.name
  };
}

export { TypedUser };
