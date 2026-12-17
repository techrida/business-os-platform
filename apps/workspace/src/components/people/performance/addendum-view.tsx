import type { PerformanceReviewPartDto, PerformanceTemplateSpec } from '@bos/contracts';

import { ADDENDUM_NOTE_KEY } from '@bos/contracts';
import { FactList, type Fact } from '@/components/ui/panel';
import { when } from '@/lib/kernel-format';

export function AddendumView({
  part,
  spec,
}: {
  part: PerformanceReviewPartDto;
  spec: PerformanceTemplateSpec;
}): React.JSX.Element {
  const answers = part.answers;
  const facts: Fact[] = [];
  if (answers === null)
    facts.push({
      key: 'note',
      label: 'Note',
      value: 'Removed after the retention period.',
      wide: true,
    });
  else {
    const note = answers[ADDENDUM_NOTE_KEY]?.text ?? null;
    facts.push({ key: 'note', label: 'Note', value: note ?? '-', wide: true });
    const questions = new Map(
      spec.sections
        .flatMap((section) => section.questions)
        .map((question) => [question.id, question]),
    );
    for (const [id, answer] of Object.entries(answers)) {
      if (id === ADDENDUM_NOTE_KEY) continue;
      const question = questions.get(id);
      const ratingLabel =
        answer.rating === null
          ? undefined
          : spec.ratingScale.labels.find((item) => item.value === answer.rating)?.label;
      facts.push({
        key: id,
        label: question?.label ?? id,
        value:
          answer.rating !== null
            ? `${answer.rating}${ratingLabel ? ` · ${ratingLabel}` : ''}`
            : (answer.text ?? '-'),
        wide: answer.text !== null,
      });
    }
  }
  if (part.submittedAt)
    facts.push({ key: 'added', label: 'Added on', value: when(part.submittedAt, 'date') });
  return <FactList facts={facts} />;
}
