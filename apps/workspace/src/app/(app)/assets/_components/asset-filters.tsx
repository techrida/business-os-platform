import { FilterBar } from '@/components/ui/filter-bar';
import { Select } from '@/components/ui/select';
import type { AssetClassDto } from '@bos/contracts';
export function AssetFilters({
  classes,
  status,
  classId,
  holderKind,
}: {
  classes: AssetClassDto[];
  status?: string | undefined;
  classId?: string | undefined;
  holderKind?: string | undefined;
}) {
  return (
    <FilterBar search={{ name: 'q', label: 'Search', placeholder: 'Number, name or serial' }}>
      <Select name="status" aria-label="Status" defaultValue={status}>
        <option value="">All statuses</option>
        <option value="draft">Draft</option>
        <option value="active">In use</option>
        <option value="disposed">Disposed</option>
      </Select>
      <Select name="assetClassId" aria-label="Class" defaultValue={classId}>
        <option value="">All classes</option>
        {classes.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </Select>
      <Select name="holderKind" aria-label="Holder" defaultValue={holderKind}>
        <option value="">All holders</option>
        <option value="employee">Person</option>
        <option value="department">Department</option>
        <option value="location">Place</option>
      </Select>
    </FilterBar>
  );
}
