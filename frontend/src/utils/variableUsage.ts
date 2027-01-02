import type { AntennaElement } from '@/types/models';
import type { VariableDefinition } from './expressionEvaluator';

const uses = (expression: string, name: string) =>
  ((expression.match(/[A-Za-z_]\w*/g) ?? []) as string[]).includes(name);

/** Names of the antennas and variables whose expressions use the variable. */
export function variableUsers(
  name: string,
  variables: readonly VariableDefinition[],
  elements: readonly AntennaElement[],
): string[] {
  return [
    ...elements
      .filter((el) => Object.values(el.expressions ?? {}).some((e) => uses(String(e), name)))
      .map((el) => el.name),
    ...variables.filter((v) => v.name !== name && uses(v.expression, name)).map((v) => v.name),
  ];
}
