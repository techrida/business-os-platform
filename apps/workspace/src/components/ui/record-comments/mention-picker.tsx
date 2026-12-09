'use client';

import { useEffect, useRef } from 'react';

import { MemberPicker, type MemberOption } from '@/components/ui/member-picker';

import styles from './record-comments.module.css';

/** The list that opens when a comment has an `@` typed in it: one choice, then it closes. */
export function MentionPicker({
  people,
  onPick,
  onClose,
}: {
  people: readonly MemberOption[];
  onPick: (person: MemberOption) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return (
    <div
      className={styles.picker}
      onKeyDown={(event) => {
        if (event.key === 'Escape') onClose();
      }}
    >
      <MemberPicker
        label="Mention someone"
        people={people}
        value=""
        open
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        onChange={(userId) => {
          const person = people.find((p) => p.id === userId);
          if (person) onPick(person);
        }}
        inputRef={ref}
        placeholder="Search by name"
      />
    </div>
  );
}
