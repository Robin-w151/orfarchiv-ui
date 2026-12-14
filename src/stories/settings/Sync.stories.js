import SyncConfirmModal from '#lib/components/settings/sync/SyncConfirmModal.svelte';
import SyncQrCode from '#lib/components/settings/sync/SyncQrCode.svelte';
import SyncView from '#lib/components/settings/sync/SyncView.svelte';

const secret = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const connectedSince = Date.UTC(2026, 0, 1);
const peers = [
  { peerId: 'peer-pixel', deviceName: 'Android · Chrome', transport: 'Direct', connectedSince },
  { peerId: 'peer-macbook', deviceName: 'macOS · Safari', transport: 'Relay', connectedSince },
];

const args = {
  settings: { deviceName: 'Linux · Firefox' },
  status: { type: 'Disabled' },
  peers: [],
  link: undefined,
  pullingPeerId: undefined,
  canScanQrCode: true,
  onCreateSecret: () => console.log('Create secret.'),
  onJoinSecret: (value) => console.log(`Join secret ${value}.`),
  onDeviceNameChange: (name) => console.log(`Change device name to ${name}.`),
  onPull: (peer) => console.log(`Pull bookmarks from ${peer.deviceName}.`),
  onRenewSecret: () => console.log('Renew secret.'),
  onEndSync: () => console.log('End sync.'),
  onScanQrCode: () => console.log('Scan QR code.'),
};

const syncOnArgs = {
  settings: { secret, deviceName: 'Linux · Firefox' },
  status: { type: 'Connected' },
  link: `https://orfarchiv.news/settings#sync=${secret}`,
};

export default {
  title: 'Settings/Sync',
  component: SyncView,
  args,
};

const Template = (args) => ({
  Component: SyncView,
  props: args,
});

export const Off = Template.bind({});

export const OnEmpty = Template.bind({});
OnEmpty.args = { ...syncOnArgs };

export const OnWithDevices = Template.bind({});
OnWithDevices.args = { ...syncOnArgs, peers };

export const PullRunning = Template.bind({});
PullRunning.args = { ...syncOnArgs, peers, pullingPeerId: peers[0].peerId };

export const Connecting = Template.bind({});
Connecting.args = { ...syncOnArgs, status: { type: 'Connecting' } };

export const Offline = Template.bind({});
Offline.args = { ...syncOnArgs, status: { type: 'Offline' } };

export const RoomFull = Template.bind({});
RoomFull.args = { ...syncOnArgs, status: { type: 'Error', code: 'RoomFull' } };

export const QrCode = () => ({
  Component: SyncQrCode,
  props: { link: syncOnArgs.link, secret: syncOnArgs.settings.secret, onClose: () => console.log('Close QR code.') },
});

export const ConfirmJoin = () => ({
  Component: SyncConfirmModal,
  props: {
    title: 'Mit diesem Schlüssel synchronisieren?',
    message:
      'Dieses Gerät wird mit den Geräten verbunden, die diesen Schlüssel verwenden. Deine Lesezeichen bleiben erhalten.',
    onConfirm: () => console.log('Confirm.'),
    onCancel: () => console.log('Cancel.'),
  },
});
