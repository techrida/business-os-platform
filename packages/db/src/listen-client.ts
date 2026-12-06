import { Client } from 'pg';

/** A Postgres channel name this client accepts: a plain lower-case identifier, so it can never carry SQL. */
const CHANNEL_NAME = /^[a-z_][a-z0-9_]{0,62}$/;

export interface ListenNotification {
  channel: string;
  payload: string | undefined;
}

/**
 * A connection that can only LISTEN (R-88). It runs no other statement and exposes no query method, so code outside
 * this package can receive pg_notify messages without holding a raw driver client that could read tenant data.
 */
export interface ListenClient {
  connect(): Promise<void>;
  listen(channel: string): Promise<void>;
  unlisten(channel: string): Promise<void>;
  on(event: 'notification', listener: (msg: ListenNotification) => void): void;
  on(event: 'error', listener: (err: Error) => void): void;
  on(event: 'end', listener: () => void): void;
  end(): Promise<void>;
}

function checkedChannel(channel: string): string {
  if (!CHANNEL_NAME.test(channel))
    throw new Error('Refused a channel name that is not a plain identifier');
  return channel;
}

/**
 * Opens a LISTEN-only client on its own connection (not a pool slot: it stays open for the life of the process).
 * The URL carries a password, so it is never logged or put in an error.
 */
export function createListenClient(connectionString: string): ListenClient {
  // TCP keepalive: a proxy or NAT that silently drops the idle socket then surfaces as an 'error' the caller can
  // reconnect on, instead of a connection that looks open and delivers nothing.
  const client = new Client({
    connectionString,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
  });
  return {
    connect: async () => {
      await client.connect();
    },
    listen: async (channel) => {
      const name = checkedChannel(channel);
      await client.query(`LISTEN ${name}`);
    },
    unlisten: async (channel) => {
      const name = checkedChannel(channel);
      await client.query(`UNLISTEN ${name}`);
    },
    on(event: 'notification' | 'error' | 'end', listener: (arg: never) => void): void {
      if (event === 'notification') {
        client.on('notification', (msg) =>
          (listener as (m: ListenNotification) => void)({
            channel: msg.channel,
            payload: msg.payload,
          }),
        );
      } else if (event === 'error') {
        client.on('error', listener as (err: Error) => void);
      } else {
        client.on('end', listener as () => void);
      }
    },
    end: () => client.end(),
  };
}
