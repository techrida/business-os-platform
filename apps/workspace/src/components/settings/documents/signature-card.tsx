'use client';

export interface SignatureCardProps {
  /** The entity the signature belongs to: the image owner. */
  organisationId: string;
  /** The current signature image, or null when none is set. */
  documentId: string | null;
}

export function SignatureCard(_props: SignatureCardProps) {
  return null;
}
