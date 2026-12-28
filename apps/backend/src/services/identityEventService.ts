import { prisma } from '../db';

// Identity's user events (POST /api/webhooks/identity). Identity retries until
// it gets a 2xx, so a handler commits before answering and a repeat is a no-op.
// Trainer's User.id is the identity user id (the event's `sub`).

export type IdentityEvent = {
  id: string;
  type: string;
  sub: string;
  occurredAt: Date;
};

export type Outcome = 'handled' | 'already_handled' | 'ignored';

/** Handled events are kept as long as backups live. */
const KEEP_HANDLED_EVENTS_MS = 15 * 24 * 60 * 60 * 1000;

export const handleIdentityEvent = async (
  event: IdentityEvent
): Promise<Outcome> => {
  const seen = await prisma.identityEvent.findUnique({
    where: { id: event.id },
  });
  if (seen) return 'already_handled';

  const record = prisma.identityEvent.create({
    data: {
      id: event.id,
      type: event.type,
      sub: event.sub,
      occurredAt: event.occurredAt,
    },
  });

  switch (event.type) {
    case 'user.deleted':
      // Cascades to workouts, FTP and the pre-identity logins.
      await prisma.$transaction([
        prisma.user.deleteMany({ where: { id: event.sub } }),
        record,
      ]);
      break;
    case 'user.strava_deleted':
      // The only Strava data trainer holds: the athlete link (and refresh
      // token) from before identity. Workouts and FTP are the user's own.
      await prisma.$transaction([
        prisma.stravaAuthentication.deleteMany({
          where: { userId: event.sub },
        }),
        record,
      ]);
      break;
    default:
      return 'ignored';
  }

  await prisma.identityEvent
    .deleteMany({
      where: {
        handledAt: { lt: new Date(Date.now() - KEEP_HANDLED_EVENTS_MS) },
      },
    })
    .catch((e) => console.error('[identityEvents] prune failed', e));
  return 'handled';
};
