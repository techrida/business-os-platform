export interface ActionState {
  key: string;
  error?: string;
  reload?: boolean;
  done?: string;
  errors?: Record<string, string>;
}

export const idleAction = (key: string): ActionState => ({ key });
