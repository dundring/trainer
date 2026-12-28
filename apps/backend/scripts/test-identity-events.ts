// Checks POST /api/webhooks/identity: only identity's service tokens get in,
// user.deleted deletes the user (and their workouts and FTP), redelivery is a
// no-op, user.strava_deleted drops the athlete link, unknown types get a 2xx.
//
// Needs Postgres that can create databases. It migrates a throwaway database
// and drops it after, so your dev data isn't touched. Build libs/database
// first (yarn build). From apps/backend:
//   TEST_ADMIN_DATABASE_URL=postgresql://postgres:password@localhost:5432/postgres \
//     npx ts-node --transpile-only scripts/test-identity-events.ts
import assert from 'node:assert';
import { execSync } from 'node:child_process';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import * as jose from 'jose';
import { PrismaClient } from '@dundring/database';

const main = async () => {
  const adminUrl =
    process.env.TEST_ADMIN_DATABASE_URL ??
    'postgresql://postgres:password@localhost:5432/postgres';
  const testDb = `trainer_identity_events_test_${process.pid}`;
  const admin = new PrismaClient({ datasources: { db: { url: adminUrl } } });
  await admin.$executeRawUnsafe(`CREATE DATABASE ${testDb}`);
  const databaseUrl = adminUrl.replace(/\/[^/]*$/, `/${testDb}`);

  // A stand-in identity: its JWKS, and tokens signed with its key.
  const { publicKey, privateKey } = await jose.generateKeyPair('RS256');
  const jwk = { ...(await jose.exportJWK(publicKey)), kid: 'k', alg: 'RS256' };
  const jwksServer = http.createServer((_req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ keys: [jwk] }));
  });
  await new Promise<void>((resolve) => jwksServer.listen(0, resolve));
  const identityUrl = `http://localhost:${(jwksServer.address() as AddressInfo).port}`;
  const audience = 'trainer-test.dundring.com/api';
  Object.assign(process.env, {
    DATABASE_URL: databaseUrl,
    IDENTITY_URL: identityUrl,
    IDENTITY_AUDIENCE: audience,
  });

  let server: http.Server | undefined;
  try {
    execSync('../../node_modules/.bin/prisma migrate deploy', {
      cwd: path.resolve(__dirname, '../../../libs/database'),
      env: process.env,
      stdio: 'ignore',
    });

    // Imported after the env is set: both read it on import.
    const express = require('express');
    const { prisma } = require('../src/db');
    const webhooks = require('../src/routes/webhooks').default;
    const app = express();
    app.use(express.json());
    app.use('/api/webhooks', webhooks);
    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    const base = `http://localhost:${(server.address() as AddressInfo).port}`;

    const sign = (claims: Record<string, unknown>, aud = audience) =>
      new jose.SignJWT(claims)
        .setProtectedHeader({ alg: 'RS256', kid: 'k' })
        .setIssuer(identityUrl)
        .setAudience(aud)
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(privateKey);
    const service = () =>
      sign({ sub: 'identity', type: 'service', scope: 'user-events' });
    let n = 0;
    const event = (type: string, sub: string) => ({
      id: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
      type,
      user_id: sub,
      occurred_at: new Date().toISOString(),
    });
    const post = async (body: unknown, token?: string | null) => {
      const res = await fetch(`${base}/api/webhooks/identity`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(token === null
            ? {}
            : { authorization: `Bearer ${token ?? (await service())}` }),
        },
        body: JSON.stringify(body),
      });
      const text = await res.text();
      let parsed: { status?: string } = {};
      try {
        parsed = JSON.parse(text);
      } catch {}
      return { status: res.status, body: parsed };
    };

    const seed = async (id: string, username: string, athleteId: number) =>
      prisma.user.create({
        data: {
          id,
          username,
          fitnessData: { create: { ftp: 250 } },
          workouts: {
            create: {
              name: 'w',
              parts: { create: { index: 0, duration: 60, power: 200 } },
            },
          },
          stravaAuthentication: { create: { athleteId } },
        },
      });
    const anna = '11111111-1111-4111-8111-111111111111';
    const bo = '22222222-2222-4222-8222-222222222222';
    await seed(anna, 'anna', 1);
    await seed(bo, 'bo', 2);

    // Only identity's service tokens for trainer, with the scope, get in.
    const e = event('user.deleted', anna);
    assert.equal((await post(e, null)).status, 401, 'no token');
    assert.equal(
      (await post(e, await sign({ sub: anna, type: 'user' }))).status,
      403,
      'a user token, even for the user themself'
    );
    assert.equal(
      (await post(e, await sign({ sub: anna }))).status,
      403,
      'an untyped (older) user token'
    );
    assert.equal(
      (
        await post(
          e,
          await sign({ sub: 'dundring', type: 'service', scope: 'user-events' })
        )
      ).status,
      403,
      'another service'
    );
    assert.equal(
      (
        await post(
          e,
          await sign({ sub: 'identity', type: 'service', scope: 'other' })
        )
      ).status,
      403,
      'wrong scope'
    );
    assert.equal(
      (
        await post(
          e,
          await sign(
            { sub: 'identity', type: 'service', scope: 'user-events' },
            'dundring.com/api'
          )
        )
      ).status,
      403,
      'a token for another API'
    );
    assert.equal(await prisma.user.count({ where: { id: anna } }), 1);

    // user.deleted: anna and everything hanging off her; bo stays.
    assert.deepEqual(await post(e), {
      status: 200,
      body: { status: 'handled' },
    });
    assert.equal(await prisma.user.count({ where: { id: anna } }), 0);
    assert.equal(await prisma.workout.count({ where: { userId: anna } }), 0);
    assert.equal(
      await prisma.fitnessData.count({ where: { userId: anna } }),
      0
    );
    assert.equal(
      await prisma.stravaAuthentication.count({ where: { userId: anna } }),
      0
    );
    assert.equal(
      await prisma.workout.count({ where: { userId: bo } }),
      1,
      "bo's workouts stay"
    );
    assert.equal(
      await prisma.identityEvent.count({ where: { id: e.id } }),
      1,
      'tombstone'
    );

    // Redelivery is a no-op.
    assert.equal((await post(e)).body.status, 'already_handled');

    // user.strava_deleted: the athlete link goes, the rest stays.
    assert.equal(
      (await post(event('user.strava_deleted', bo))).body.status,
      'handled'
    );
    assert.equal(
      await prisma.stravaAuthentication.count({ where: { userId: bo } }),
      0
    );
    assert.equal(await prisma.user.count({ where: { id: bo } }), 1);
    assert.equal(await prisma.workout.count({ where: { userId: bo } }), 1);
    assert.equal(await prisma.fitnessData.count({ where: { userId: bo } }), 1);

    // A user trainer has never seen, an unknown type, a bad body.
    assert.equal(
      (await post(event('user.deleted', 'never-used-trainer'))).body.status,
      'handled'
    );
    const unknown = event('user.merged', bo);
    assert.deepEqual(await post(unknown), {
      status: 200,
      body: { status: 'ignored' },
    });
    assert.equal(
      await prisma.identityEvent.count({ where: { id: unknown.id } }),
      0
    );
    assert.equal(
      (await post({ ...event('user.deleted', bo), id: 'nope' })).status,
      400
    );

    // Handled events older than 15 days are pruned.
    await prisma.identityEvent.update({
      where: { id: e.id },
      data: { handledAt: new Date(Date.now() - 16 * 24 * 60 * 60 * 1000) },
    });
    await post(event('user.deleted', 'someone-else'));
    assert.equal(
      await prisma.identityEvent.count({ where: { id: e.id } }),
      0,
      'pruned'
    );

    await prisma.$disconnect();
    console.log('✓ identity events');
  } finally {
    server?.close();
    jwksServer.close();
    await admin.$executeRawUnsafe(
      `DROP DATABASE IF EXISTS ${testDb} WITH (FORCE)`
    );
    await admin.$disconnect();
  }
};

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
