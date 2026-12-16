import type {
  ChangeEmployeeSalaryBody,
  SaveSalaryStructureBody,
} from '@bos/contracts';

export function parseStructure(
  _form: FormData,
):
  | { ok: true; id: string | null; data: SaveSalaryStructureBody }
  | { ok: false; errors: Record<string, string> } {
  throw new Error('not implemented');
}

export function parseSalaryChange(
  _form: FormData,
):
  | { ok: true; employeeId: string; data: ChangeEmployeeSalaryBody }
  | { ok: false; errors: Record<string, string> } {
  throw new Error('not implemented');
}
