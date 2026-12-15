import type { PortalContractDto, PortalDisplay } from '@bos/contracts';

export function ContractView({
  contract,
  display,
}: {
  contract: PortalContractDto;
  display?: PortalDisplay;
}) {
  void contract;
  void display;
  return null;
}
