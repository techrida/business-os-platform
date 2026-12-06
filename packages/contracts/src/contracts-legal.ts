// Filled by units C11 (CONTRACT_TYPES) and C14 (names/commercial/api.md section 3.6). Created empty by C00 so that unit adds no index line.
import { z } from 'zod';

/** The eight contract types (names/commercial/tables.md section 5; C14 adds the contract schemas below). */
export const CONTRACT_TYPES = [
  'fixed_price',
  'time_material',
  'retainer_amc',
  'subscription',
  'hardware_sale',
  'nda',
  'sla',
  'partnership',
] as const;
export const ContractTypeSchema = z.enum(CONTRACT_TYPES);
export type ContractType = z.infer<typeof ContractTypeSchema>;
