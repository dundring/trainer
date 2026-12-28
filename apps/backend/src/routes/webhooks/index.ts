import * as express from 'express';
import { identityService } from '../../services';
import { handleIdentityEvent } from '../../services/identityEventService';
import { logger } from '../../logger';

const router = express.Router();

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Identity's user-event outbox POSTs here and retries until it gets a 2xx.
// Unknown event types get a 2xx too, so identity can add types first.
router.post('/identity', async (req, res) => {
  const token = req.headers['authorization']?.split(' ')[1];
  if (!token) return res.status(401).send({ error: 'Unauthorized' });
  try {
    await identityService.verifyServiceToken(token, 'user-events');
  } catch {
    return res.status(403).send({ error: 'Forbidden' });
  }

  const { id, type, user_id, occurred_at } = req.body ?? {};
  const occurredAt = new Date(occurred_at);
  if (
    typeof id !== 'string' ||
    !uuid.test(id) ||
    typeof type !== 'string' ||
    typeof user_id !== 'string' ||
    !user_id ||
    Number.isNaN(occurredAt.getTime())
  ) {
    return res.status(400).send({ error: 'Invalid event' });
  }

  try {
    const status = await handleIdentityEvent({
      id,
      type,
      sub: user_id,
      occurredAt,
    });
    logger.info(`[identityEvents] ${id} (${type}): ${status}`);
    return res.send({ status });
  } catch (e) {
    logger.error(`[identityEvents] ${id} (${type}) failed: ${e}`);
    return res.status(500).send({ error: 'Failed to handle event' });
  }
});

export default router;
