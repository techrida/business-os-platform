import type { PortalDisplay, SignerDto } from '@bos/contracts';

export function SignerList({
  signers,
  companyName,
  display,
}: {
  signers: readonly SignerDto[];
  companyName: string;
  display?: PortalDisplay;
}) {
  void signers;
  void companyName;
  void display;
  return null;
}
