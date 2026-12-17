// People go-live checklist (P7 H27). names/people/api.md section 13, names/people/ui.md section 9b.
import { z } from 'zod';

export const GO_LIVE_ITEM_STATES = ['empty', 'not_confirmed', 'ok'] as const;
export const GoLiveItemStateSchema = z.enum(GO_LIVE_ITEM_STATES);
export type GoLiveItemState = z.infer<typeof GoLiveItemStateSchema>;

export const PeopleGoLiveItemSchema = z.strictObject({
  key: z.string(),
  label: z.string(),
  state: GoLiveItemStateSchema,
  blocksGoLive: z.boolean(),
  href: z.string(),
});
export type PeopleGoLiveItem = z.infer<typeof PeopleGoLiveItemSchema>;

export const PeopleGoLiveDtoSchema = z.strictObject({
  ready: z.boolean(),
  items: z.array(PeopleGoLiveItemSchema),
});
export type PeopleGoLiveDto = z.infer<typeof PeopleGoLiveDtoSchema>;
