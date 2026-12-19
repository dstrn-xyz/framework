/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseDeviceFlag,
  parseSimctlDevices,
  parseDevicectlDevices,
  parseXctraceDevices,
  parseAdbDevices,
  matchDeviceTargets,
  orderTargets,
  formatTargetLabel,
  androidDeviceUrl,
  selectDefaultTarget,
  iosLaunchCommands
} from '../console/commands/Native/SimulateCommand.js';

const DEVICECTL_TABLE = [
  'Name               Hostname                            Identifier                             State                Model',
  '----------------   ---------------------------------   ------------------------------------   ------------------   ------------------------------------',
  'Apple Vision Pro   Apple-Vision-Pro.coredevice.local   C2B47BCC-7207-583C-8B61-185523C79007   unavailable          Apple Vision Pro (RealityDevice14,1)',
  'dstrn              dstrn.coredevice.local              DA33EB5A-6C0D-543B-ACCE-C8A65B243759   available (paired)   iPhone 17 Pro Max (iPhone18,2)'
].join('\n');

const DEVICECTL_TABLE_WITH_UDID = [
  'Name               Hostname                            Identifier                             State                Model                                  UDID',
  '----------------   ---------------------------------   ------------------------------------   ------------------   ------------------------------------   -------------------------',
  'Apple Vision Pro   Apple-Vision-Pro.coredevice.local   C2B47BCC-7207-583C-8B61-185523C79007   unavailable          Apple Vision Pro (RealityDevice14,1)   00008112-0016605C3C83A01E',
  'dstrn              dstrn.coredevice.local              DA33EB5A-6C0D-543B-ACCE-C8A65B243759   available (paired)   iPhone 17 Pro Max (iPhone18,2)         00008150-001A7C8C0CE2401C'
].join('\n');

const XCTRACE_LIST = [
  '== Devices ==',
  'dstrn’s MBP (018E4E1C-E6BD-5D02-9714-42A652A19ED7)',
  'dstrn (26.5) (00008150-001A7C8C0CE2401C)',
  '',
  '== Devices Offline ==',
  'Apple Vision Pro (26.5) (00008112-0016605C3C83A01E)',
  '',
  '== Simulators ==',
  'iPhone 17 Simulator (26.2) (FB7C864D-A5AF-47CB-A839-4A5C93CEFBB1)'
].join('\n');

const ADB_DEVICES = [
  'List of devices attached',
  'emulator-5554\tdevice product:sdk_gphone64_arm64 model:sdk_gphone64_arm64 device:emu64a transport_id:1',
  'R58M123456\tunauthorized usb:1-1 product:beyond1 model:SM_G975F device:beyond1 transport_id:2',
  '192.168.1.5:5555\toffline',
  '????????????\tno permissions (user in plugdev group; are your udev rules wrong?); see [http://developer.android.com/tools/device.html]'
].join('\n');

const TARGETS = [
  { name: 'dstrn', model: 'iPhone 17 Pro Max', udid: '00008150-001A7C8C0CE2401C', identifier: 'DA33EB5A-6C0D-543B-ACCE-C8A65B243759', kind: 'device' },
  { name: 'sdk gphone64 arm64', model: 'sdk gphone64 arm64', serial: 'emulator-5554', udid: 'emulator-5554', kind: 'emulator' },
  { name: 'iPhone 17', udid: 'FB7C864D-A5AF-47CB-A839-4A5C93CEFBB1', kind: 'simulator' }
];

describe('simulate device flag', () => {
  it('parses --device= and --device <value> forms', () => {
    assert.strictEqual(parseDeviceFlag([]), undefined);
    assert.strictEqual(parseDeviceFlag(['--ios']), undefined);
    assert.strictEqual(parseDeviceFlag(['--ios', '--device=Pixel 8']), 'Pixel 8');
    assert.strictEqual(parseDeviceFlag(['--device', 'emulator-5554', '--android']), 'emulator-5554');
    assert.strictEqual(parseDeviceFlag(['--device=  dstrn  ']), 'dstrn');
  });

  it('returns null when --device has no value', () => {
    assert.strictEqual(parseDeviceFlag(['--device']), null);
    assert.strictEqual(parseDeviceFlag(['--device=']), null);
    assert.strictEqual(parseDeviceFlag(['--device', '--ios']), null);
  });
});

describe('simulate device discovery', () => {
  it('parses simctl runtimes and availability', () => {
    const targets = parseSimctlDevices({
      devices: {
        'com.apple.CoreSimulator.SimRuntime.iOS-26-2': [
          { udid: 'FB7C864D-A5AF-47CB-A839-4A5C93CEFBB1', name: 'iPhone 17', state: 'Shutdown', isAvailable: true },
          { udid: 'DF80C716-7444-47E1-B4B2-FBCFC7608D51', name: 'iPhone 16e', state: 'Booted', isAvailable: false }
        ],
        'com.apple.CoreSimulator.SimRuntime.watchOS-26-2': [
          { udid: '3D4952A4-09EE-4BA1-BF8A-2C4BA18B2CE6', name: 'Apple Watch', state: 'Shutdown' }
        ]
      }
    });

    assert.strictEqual(targets.length, 3);
    const iphone = targets.find(t => t.name === 'iPhone 17');
    assert.strictEqual(iphone.kind, 'simulator');
    assert.strictEqual(iphone.runtime, 'com.apple.CoreSimulator.SimRuntime.iOS-26-2');
    assert.strictEqual(iphone.usable, true);
    assert.strictEqual(targets.find(t => t.name === 'iPhone 16e').usable, false);
    assert.deepStrictEqual(parseSimctlDevices(null), []);
    assert.deepStrictEqual(parseSimctlDevices({ devices: { broken: 'nope' } }), []);
  });

  it('parses devicectl table rows with state and model', () => {
    const targets = parseDevicectlDevices(DEVICECTL_TABLE);

    assert.strictEqual(targets.length, 2);
    const phone = targets.find(t => t.name === 'dstrn');
    assert.strictEqual(phone.kind, 'device');
    assert.strictEqual(phone.state, 'available (paired)');
    assert.strictEqual(phone.model, 'iPhone 17 Pro Max (iPhone18,2)');
    assert.strictEqual(phone.udid, phone.identifier);
    assert.strictEqual(phone.usable, true);
    assert.strictEqual(targets.find(t => t.name === 'Apple Vision Pro').usable, false);
  });

  it('keeps the hardware udid column for xcodebuild destinations', () => {
    const targets = parseDevicectlDevices(DEVICECTL_TABLE_WITH_UDID);
    const phone = targets.find(t => t.name === 'dstrn');

    assert.strictEqual(phone.udid, '00008150-001A7C8C0CE2401C');
    assert.strictEqual(phone.identifier, 'DA33EB5A-6C0D-543B-ACCE-C8A65B243759');
  });

  it('parses xctrace devices and skips macs and simulators', () => {
    const targets = parseXctraceDevices(XCTRACE_LIST);

    assert.strictEqual(targets.length, 2);
    const phone = targets.find(t => t.name === 'dstrn');
    assert.strictEqual(phone.udid, '00008150-001A7C8C0CE2401C');
    assert.strictEqual(phone.usable, true);
    const vision = targets.find(t => t.name === 'Apple Vision Pro');
    assert.strictEqual(vision.state, 'unavailable');
    assert.strictEqual(vision.usable, false);
    assert.ok(!targets.some(t => t.name.includes('MBP')));
    assert.ok(!targets.some(t => t.name.includes('Simulator')));
  });

  it('parses adb -l output including unauthorized and offline targets', () => {
    const targets = parseAdbDevices(ADB_DEVICES);

    assert.strictEqual(targets.length, 4);
    const emulator = targets.find(t => t.serial === 'emulator-5554');
    assert.strictEqual(emulator.kind, 'emulator');
    assert.strictEqual(emulator.model, 'sdk_gphone64_arm64');
    assert.strictEqual(emulator.name, 'sdk gphone64 arm64');
    assert.strictEqual(emulator.usable, true);

    const unauthorized = targets.find(t => t.serial === 'R58M123456');
    assert.strictEqual(unauthorized.state, 'unauthorized');
    assert.strictEqual(unauthorized.model, 'SM_G975F');
    assert.strictEqual(unauthorized.name, 'SM G975F');
    assert.strictEqual(unauthorized.usable, false);

    assert.strictEqual(targets.find(t => t.serial === '192.168.1.5:5555').state, 'offline');
    assert.strictEqual(targets.find(t => t.serial === '????????????').state, 'unauthorized');
  });
});

describe('simulate target matching', () => {
  it('prefers an exact id over name and model substrings', () => {
    assert.deepStrictEqual(matchDeviceTargets(TARGETS, 'emulator-5554').map(t => t.name), ['sdk gphone64 arm64']);
    assert.deepStrictEqual(matchDeviceTargets(TARGETS, 'da33eb5a-6c0d-543b-acce-c8a65b243759').map(t => t.name), ['dstrn']);
    assert.deepStrictEqual(matchDeviceTargets(TARGETS, 'dstrn').map(t => t.name), ['dstrn']);
  });

  it('matches model substrings case insensitively and returns nothing for misses', () => {
    assert.deepStrictEqual(matchDeviceTargets(TARGETS, 'iphone 17 pro').map(t => t.name), ['dstrn']);
    assert.deepStrictEqual(matchDeviceTargets(TARGETS, 'nope'), []);
    assert.deepStrictEqual(matchDeviceTargets(TARGETS, ''), []);
  });

  it('orders real devices before emulators and simulators without mutating input', () => {
    const input = [{ kind: 'simulator' }, { kind: 'device' }, { kind: 'emulator' }];
    assert.deepStrictEqual(orderTargets(input).map(t => t.kind), ['device', 'emulator', 'simulator']);
    assert.deepStrictEqual(input.map(t => t.kind), ['simulator', 'device', 'emulator']);
  });

  it('formats labels with model, id, kind and unusable state', () => {
    assert.strictEqual(
      formatTargetLabel({ name: 'dstrn', model: 'iPhone 17 Pro Max', udid: 'ABC', kind: 'device' }),
      'dstrn - iPhone 17 Pro Max (ABC) [device]'
    );
    assert.strictEqual(
      formatTargetLabel({ name: 'iPhone 16e', udid: 'XYZ', kind: 'simulator', state: 'Shutdown', usable: false }),
      'iPhone 16e (XYZ) [simulator, Shutdown]'
    );
    assert.strictEqual(
      formatTargetLabel({ name: 'Pixel', model: 'Pixel', serial: 'adb-1', kind: 'device' }),
      'Pixel (adb-1) [device]'
    );
  });

  it('maps localhost to the emulator loopback alias only for emulators', () => {
    assert.strictEqual(androidDeviceUrl('http://localhost:8250', 'emulator-5554'), 'http://10.0.2.2:8250');
    assert.strictEqual(androidDeviceUrl('http://127.0.0.1:8250', 'emulator-5554'), 'http://10.0.2.2:8250');
    assert.strictEqual(androidDeviceUrl('http://localhost:8250/m', 'emulator-5554'), 'http://10.0.2.2:8250/m');
    assert.strictEqual(androidDeviceUrl('http://localhost:8250', 'R58M123456'), 'http://localhost:8250');
    assert.strictEqual(androidDeviceUrl('http://192.168.1.10:8250', 'emulator-5554'), 'http://192.168.1.10:8250');
  });

  it('matches raw adb model values and their spaced form', () => {
    const targets = parseAdbDevices(ADB_DEVICES);
    assert.deepStrictEqual(matchDeviceTargets(targets, 'SM_G975F').map(t => t.serial), ['R58M123456']);
    assert.deepStrictEqual(matchDeviceTargets(targets, 'SM G975F').map(t => t.serial), ['R58M123456']);
  });

  it('keeps a deterministic default for non tty runs', () => {
    const simulator = { kind: 'simulator', usable: true };
    const phone = { kind: 'device', usable: true };
    assert.strictEqual(selectDefaultTarget([phone, simulator], simulator), simulator);
    assert.strictEqual(selectDefaultTarget([phone], null), phone);
    assert.strictEqual(selectDefaultTarget([phone, simulator], null), null);
    assert.strictEqual(selectDefaultTarget([{ usable: false }], null), null);
  });
});

describe('simulate ios launch assembly', () => {
  it('installs and launches on the chosen simulator udid', () => {
    const target = { kind: 'simulator', udid: 'FB7C864D-A5AF-47CB-A839-4A5C93CEFBB1' };
    const commands = iosLaunchCommands(target, {
      appPath: '/tmp/App.app',
      identifier: 'com.test.app',
      devUrl: 'http://192.168.1.10:8250'
    });

    assert.deepStrictEqual(commands[1], ['xcrun', ['simctl', 'install', target.udid, '/tmp/App.app']]);
    assert.deepStrictEqual(commands[2], ['xcrun', ['simctl', 'launch', target.udid, 'com.test.app', '--env', 'DSTRN_DEV_URL=http://192.168.1.10:8250']]);
    assert.ok(!commands.flat(2).join(' ').includes('booted'));
  });

  it('installs and launches physical devices through devicectl', () => {
    const target = { kind: 'device', udid: '00008150-001A7C8C0CE2401C', identifier: 'DA33EB5A-6C0D-543B-ACCE-C8A65B243759' };
    const commands = iosLaunchCommands(target, {
      appPath: '/tmp/App.app',
      identifier: 'com.test.app',
      devUrl: 'http://192.168.1.10:8250'
    });

    assert.deepStrictEqual(commands[0][1].slice(0, 5), ['devicectl', 'device', 'install', 'app', '--device']);
    assert.ok(commands[0][1].includes(target.udid));
    assert.ok(commands[1][1].includes('--environment-variables'));
    assert.ok(commands[1][1].join(' ').includes('DSTRN_DEV_URL'));
  });
});
