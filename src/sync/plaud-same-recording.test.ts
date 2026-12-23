import { expect, test } from 'bun:test';
import { findCloudCopy, findDeviceCopy, sessionStart } from './plaud-same-recording';

const start = 1_798_000_000;
const rows = [
  { id: 'ble', sourceId: `TESTSERIAL:${start}`, transport: 'ble', recordedAt: sessionStart(start) },
  { id: 'cloud', sourceId: 'f_1', transport: 'cloud', recordedAt: sessionStart(start + 60) },
];

test('links the cloud and Bluetooth copies of one recording by start time', () => {
  expect(findDeviceCopy(rows, { serial: 'TESTSERIAL', startTimeMs: start * 1000 + 900 })?.id).toBe('ble');
  expect(findCloudCopy(rows, start + 60)?.id).toBe('cloud');
});
test('keeps other recordings, recorders and unusable start times apart', () => {
  expect(findDeviceCopy(rows, { serial: 'TESTSERIAL', startTimeMs: (start + 10) * 1000 })).toBeUndefined();
  expect(findDeviceCopy(rows, { serial: 'OTHER', startTimeMs: start * 1000 })).toBeUndefined();
  expect(findDeviceCopy(rows, { serial: null, startTimeMs: start * 1000 })).toBeUndefined();
  expect(findCloudCopy(rows, start)).toBeUndefined();
  expect(findCloudCopy(rows, 7)).toBeUndefined();
  expect(sessionStart(7)).toBeNull();
});
