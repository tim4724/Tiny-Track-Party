'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const protocol = require('../public/shared/protocol.js');

test('TV test phones join the room and relay instance from the on-screen QR', async () => {
  const { phoneRelayURL } = await import('../scripts/lib/phone.mjs');
  const relay = 'wss://relay.test';
  const url = 'https://game.test/AbC123?pbp=androidtv';
  assert.equal(phoneRelayURL(relay, 'AbC123', url + '#shard%2B1'), 'wss://relay.test/AbC123?instance=shard%2B1');
  assert.equal(phoneRelayURL(relay, 'AbC123', url), 'wss://relay.test/AbC123');
  assert.equal(phoneRelayURL(relay, 'AbC123'), 'wss://relay.test/AbC123');
  assert.throws(() => phoneRelayURL(relay, 'wrong', url), /room disagree/);
});

test('TV checks require every countdown number in order even when the race starts', async () => {
  const { Phone } = await import('../scripts/lib/phone.mjs');
  const countdown = Array.from({ length: protocol.COUNTDOWN_SECONDS }, (_, i) => protocol.COUNTDOWN_SECONDS - i);
  async function check(beats) {
    const phone = new Phone(protocol);
    const results = [];
    const send = msg => phone._onText(JSON.stringify(msg));
    send({ type: 'state', data: { roomState: 'countdown' } });
    const waiting = phone.checkCountdown((name, ok) => results.push(ok));
    for (const n of beats) send({ type: 'message', from: 0, data: { type: protocol.MSG.COUNTDOWN, n } });
    send({ type: 'state', data: { roomState: 'playing' } });
    assert.equal(await waiting, true);
    return results;
  }
  assert.deepEqual(await check([...countdown, 0]), [true, true]);
  assert.deepEqual(await check(countdown), [false, true]);
  assert.deepEqual(await check([...countdown.slice(1), 0]), [false, true]);
  assert.deepEqual(await check([...countdown.toReversed(), 0]), [false, true]);
  assert.deepEqual(await check([...countdown, 0, 0]), [false, true]);
  assert.deepEqual(await check([]), [false, true]);
});

test('a guest missing the countdown fails the TV check even if the host saw it', async () => {
  const { Phone, checkRaceStart } = await import('../scripts/lib/phone.mjs');
  const host = new Phone(protocol, { name: 'Host' });
  const guest = new Phone(protocol, { name: 'Guest' });
  const players = [{ peerIndex: 1, inRace: true }, { peerIndex: 2, inRace: true }];
  for (const [i, phone] of [host, guest].entries()) {
    phone.peerIndex = players[i].peerIndex;
    phone.snapshot = { players, roomState: 'playing' };
  }
  for (let n = protocol.COUNTDOWN_SECONDS; n >= 0; --n) {
    host.fromDisplay.push({ type: protocol.MSG.COUNTDOWN, n });
  }
  const failures = [];
  const racing = await checkRaceStart(host, guest, (name, ok) => { if (!ok) failures.push(name); });
  assert.equal(racing, true);
  assert.equal(failures.length, 1);
  assert.match(failures[0], /Guest.*countdown/);
});

test('the Apple TV check and its test runner target the same explicit simulator', async () => {
  const { appTarget, targetId } = await import('../scripts/lib/tvos-app.mjs');
  const { resolveDestination } = await import('../scripts/lib/tvos-device.mjs');
  for (const id of [['--device', 'test-tv'], ['--device=test-tv']]) {
    const target = appTarget(['--sim', ...id, '--full']);
    assert.equal(targetId(target), 'test-tv');
    assert.equal(resolveDestination(target), 'platform=tvOS Simulator,id=test-tv');
  }
  assert.throws(() => appTarget(['--device', '--full']), /--device/);
  assert.throws(() => appTarget(['--sim', '--device=']), /--device/);
});
