import { ST25TB } from '../device/st25tb-protocol.mjs';
import { Device } from '../device/device.mjs';
import { ask } from './dialogs.mjs';

const u32 = (bytes) =>
  ((bytes?.[0] ?? 0) * 0x1000000 +
    (bytes?.[1] ?? 0) * 0x10000 +
    (bytes?.[2] ?? 0) * 0x100 +
    (bytes?.[3] ?? 0)) >>>
  0;

const fromU32 = (value) => [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];

export function bswap32(value) {
  value >>>= 0;
  return (
    (((value & 255) << 24) |
      ((value & 0xff00) << 8) |
      ((value & 0xff0000) >>> 8) |
      ((value >>> 24) & 255)) >>>
    0
  );
}

export function encodeDecodeBlock(value) {
  value >>>= 0;
  value ^=
    ((value & 0x00c00000) << 6) |
    ((value & 0x0000c000) << 12) |
    ((value & 0x000000c0) << 18) |
    ((value & 0x000c0000) >>> 6) |
    ((value & 0x00030000) >>> 12) |
    ((value & 0x00000300) >>> 6);
  value ^=
    ((value & 0x30000000) >>> 6) |
    ((value & 0x0c000000) >>> 12) |
    ((value & 0x03000000) >>> 18) |
    ((value & 0x00003000) << 6) |
    ((value & 0x00000030) << 12) |
    ((value & 0x0000000c) << 6);
  value ^=
    ((value & 0x00c00000) << 6) |
    ((value & 0x0000c000) << 12) |
    ((value & 0x000000c0) << 18) |
    ((value & 0x000c0000) >>> 6) |
    ((value & 0x00030000) >>> 12) |
    ((value & 0x00000300) >>> 6);
  return value >>> 0;
}

export function blockChecksum(value, block) {
  let sum = 0xff - block;
  for (let index = 0; index < 6; index++) {
    sum -= (value >>> (index * 4)) & 15;
  }
  sum &= 255;
  return ((value & 0x00ffffff) | (sum << 24)) >>> 0;
}

export function checksumOk(value, block) {
  return ((value >>> 24) & 255) === ((blockChecksum(value, block) >>> 24) & 255);
}

export function srix4kKeys(document) {
  const memory = document.memory;
  const value = (block) => u32(memory[block] || [255, 255, 255, 255]);
  const uid = u32(document.card.uid.slice(0, 4));
  const uidLow = u32(document.card.uid.slice(4));
  const otp = (0 - bswap32(value(0x06))) >>> 0;
  const b18 = encodeDecodeBlock(value(0x18));
  const b19 = encodeDecodeBlock(value(0x19));
  const vendorNominal = ((b18 << 16) | (b19 & 0xffff)) >>> 0;
  const vendorCalculation = (vendorNominal + 1) >>> 0;
  const master = (uidLow * vendorCalculation) >>> 0;
  const session = (master * otp) >>> 0;
  return { uid, uidLow, otp, vendorNominal, vendorCalculation, master, session };
}

export function srix4kInfo(document) {
  const memory = document.memory;
  const block = (index) => u32(memory[index] || [255, 255, 255, 255]);
  const keys = srix4kKeys(document);
  const lock = block(0x05) & 255;
  const creditEncrypted = block(0x21);
  const creditPlain = encodeDecodeBlock(creditEncrypted ^ keys.session);
  const credit = creditPlain & 0xffff;
  const precedent = encodeDecodeBlock(block(0x23)) & 0xffff;
  const operation = block(0x12) & 0xffffff;
  const reset = block(0x18) === 0x8fcd0f48 && block(0x19) === 0xc0820007;
  const slots = [];
  for (let index = 0; index < 8; index++) {
    const transaction = block(0x34 + index);
    slots.push({
      index,
      day: (transaction >>> 27) & 31,
      month: (transaction >>> 23) & 15,
      year: 2000 + ((transaction >>> 16) & 255),
      cents: transaction & 0xffff,
      used: transaction !== 0xffffffff && transaction !== 0
    });
  }
  let pointer = block(0x3c);
  if (pointer === 0xffffffff) {
    pointer = 7;
  } else {
    pointer = encodeDecodeBlock(pointer ^ (block(0x07) & 0xffffff));
    pointer = (pointer >>> 16) & 255;
  }
  let checksumValid = 0;
  let checksumTotal = 0;
  for (let index = 0x10; index < 128; index++) {
    if (index >= 0x34 && index <= 0x3b) {
      continue;
    }
    const value = block(index);
    if (value === 0xffffffff) {
      continue;
    }
    checksumTotal++;
    if (
      checksumOk(value, index) ||
      checksumOk(encodeDecodeBlock(value), index) ||
      checksumOk(encodeDecodeBlock(value ^ keys.session), index) ||
      checksumOk(encodeDecodeBlock(value ^ (block(0x07) & 0xffffff)), index)
    ) {
      checksumValid++;
    }
  }
  const protectedCard =
    lock === 0x7f &&
    ![
      creditEncrypted,
      encodeDecodeBlock(creditEncrypted),
      encodeDecodeBlock(creditEncrypted ^ keys.session)
    ].some((value) => checksumOk(value, 0x21));
  return {
    keys,
    lock: { byte: lock, hasLock: lock === 0x7f },
    credit,
    precedent,
    operation,
    reset,
    protected: protectedCard,
    slots,
    pointer: pointer > 7 ? 7 : pointer,
    checksumValid,
    checksumTotal
  };
}

export function srix4kVendor(document) {
  const memory = document.memory;
  const block = (index) => u32(memory[index] || [255, 255, 255, 255]);
  const high = encodeDecodeBlock(block(0x18));
  const low = encodeDecodeBlock(block(0x19));
  return ((high << 16) | (low & 0xffff)) >>> 0;
}

export function srix4kResetPlan(document) {
  const resetVendor = 0xfedc0123;
  const memory = document.memory;
  const value = (block) => u32(memory[block] || [255, 255, 255, 255]);
  const pd = value(0x08);
  const day = ((pd >>> 28) & 15) * 10 + ((pd >>> 24) & 15);
  const month = ((pd >>> 20) & 15) * 10 + ((pd >>> 16) & 15);
  const year = (pd & 15) * 1000 + ((pd >>> 4) & 15) * 100 + ((pd >>> 12) & 15) * 10 + ((pd >>> 8) & 15);
  let y = year;
  let m = month;
  if (m < 3) {
    y--;
    m += 12;
  }
  const elapsed = Math.floor(y * 365 + y / 4 - y / 100 + y / 400 + (m * 153 + 3) / 5 + day - 728692) >>> 0;
  const kidMsb = value(0x07) & 0xff000000;
  const elapsedPacked =
    (kidMsb >>> 8) |
    ((Math.floor(elapsed / 1000) % 10) << 12) |
    ((Math.floor(elapsed / 100) % 10) << 8) |
    ((Math.floor(elapsed / 10) % 10) << 4) |
    (elapsed % 10);
  const dateMirror = ((pd >>> 8) & 255) | (((pd >>> 16) & 255) << 8) | (((pd >>> 24) & 255) << 16);
  const otp = (0 - bswap32(value(0x06))) >>> 0;
  const resetVendorCalculation = (resetVendor + 1) >>> 0;
  const resetMaster = (u32(document.card.uid.slice(4)) * resetVendorCalculation) >>> 0;
  const resetSession = (resetMaster * otp) >>> 0;
  const plan = [];
  for (let block = 0x10; block < 128; block++) {
    let raw = null;
    if ([0x10, 0x14, 0x3f, 0x43].includes(block)) {
      raw = encodeDecodeBlock(blockChecksum(elapsedPacked >>> 0, block));
    } else if ([0x11, 0x15, 0x40, 0x44].includes(block)) {
      raw = blockChecksum(value(0x07), block);
    } else if ([0x22, 0x26, 0x51, 0x55].includes(block)) {
      raw = encodeDecodeBlock(blockChecksum(dateMirror >>> 0, block));
    } else if ([0x12, 0x16, 0x41, 0x45].includes(block)) {
      raw = blockChecksum(1, block);
    } else if ([0x13, 0x17, 0x42, 0x46].includes(block)) {
      raw = blockChecksum(0x00040013, block);
    } else if ([0x18, 0x47].includes(block)) {
      raw = encodeDecodeBlock(blockChecksum((resetVendor >>> 16) & 0xffff, block));
    } else if ([0x19, 0x48].includes(block)) {
      raw = encodeDecodeBlock(blockChecksum(resetVendor & 0xffff, block));
    } else if ([0x1c, 0x4b].includes(block)) {
      raw = encodeDecodeBlock(blockChecksum((resetVendor >>> 16) & 0xffff, block));
    } else if ([0x1d, 0x4c].includes(block)) {
      raw = encodeDecodeBlock(blockChecksum(resetVendor & 0xffff, block));
    } else if ([0x21, 0x25].includes(block)) {
      raw = encodeDecodeBlock(blockChecksum(0, block)) ^ resetSession;
    } else if ([0x20, 0x24, 0x4f, 0x53].includes(block)) {
      raw = encodeDecodeBlock(blockChecksum(0x00010000, block));
    } else if (
      [0x1a, 0x1b, 0x1e, 0x1f, 0x23, 0x27, 0x49, 0x4a, 0x4d, 0x4e, 0x50, 0x52, 0x54, 0x56].includes(block)
    ) {
      raw = encodeDecodeBlock(blockChecksum(0, block));
    }
    if (raw !== null) {
      const after = fromU32(raw);
      const before = memory[block];
      if (before && before.join() !== after.join()) {
        plan.push({ block, before: [...before], after });
      }
    }
  }
  return plan;
}

export function srix4kVendorImportPlan(tagDocument, vendor) {
  const oldKeys = srix4kKeys(tagDocument);
  const memory = tagDocument.memory.map((block) => (block ? [...block] : null));
  const oldCredit = u32(memory[0x21]);
  const oldRedundant = u32(memory[0x25]);
  const high = (vendor >>> 16) & 0xffff;
  const low = vendor & 0xffff;
  const b18 = encodeDecodeBlock(blockChecksum(high, 0x18));
  const b19 = encodeDecodeBlock(blockChecksum(low, 0x19));

  memory[0x18] = fromU32(b18);
  memory[0x19] = fromU32(b19);
  const temp = { card: tagDocument.card, memory };
  const newKeys = srix4kKeys(temp);
  memory[0x21] = fromU32(oldCredit ^ oldKeys.session ^ newKeys.session);
  memory[0x25] = fromU32(oldRedundant ^ oldKeys.session ^ newKeys.session);

  const m18 = encodeDecodeBlock(encodeDecodeBlock(b18));
  memory[0x1c] = fromU32(encodeDecodeBlock(blockChecksum(m18, 0x1c)));
  const m19 = encodeDecodeBlock(encodeDecodeBlock(b19));
  memory[0x1d] = fromU32(encodeDecodeBlock(blockChecksum(m19, 0x1d)));

  const plan = [];
  for (const block of [0x18, 0x19, 0x21, 0x25, 0x1c, 0x1d]) {
    const before = tagDocument.memory[block];
    const after = memory[block];
    if (before && after && before.join() !== after.join()) {
      plan.push({ block, before: [...before], after });
    }
  }
  return plan;
}

export function srix4kCreditPlan(tagDocument, cents, date = new Date(), mode = 'add') {
  if (!Number.isInteger(cents) || cents < 0 || cents > 0xffff || !['add', 'set'].includes(mode)) {
    throw new Error('Credit amount must be an integer from 0 to 65535 cents');
  }
  const target = cents;
  const memory = tagDocument.memory.map((block) => (block ? [...block] : null));
  const temp = { card: tagDocument.card, memory };
  let keys = srix4kKeys(temp);
  const value = (block) => u32(memory[block] || [255, 255, 255, 255]);
  const readCredit = () => encodeDecodeBlock(value(0x21) ^ keys.session) & 0xffff;
  let actual = mode === 'set' ? 0 : readCredit();
  if (mode === 'add' && actual + target > 0xffff) {
    throw new Error('The resulting credit exceeds the MyKey 16-bit value');
  }
  let current = srix4kInfo(temp).pointer;

  if (mode === 'set') {
    memory[0x21] = fromU32(encodeDecodeBlock(blockChecksum(0, 0x21)) ^ keys.session);
    memory[0x25] = fromU32(encodeDecodeBlock(blockChecksum(0, 0x25)) ^ keys.session);
    for (let block = 0x34; block <= 0x3c; block++) {
      memory[block] = [255, 255, 255, 255];
    }
    current = 7;
  }

  const day = date.getDate();
  const month = date.getMonth() + 1;
  const year = date.getFullYear();
  let remaining = target - (mode === 'set' ? 0 : readCredit());
  if (remaining < 0) {
    remaining = 0;
  }

  const increments = [200, 100, 50, 20, 10, 5];
  let precedent = actual;
  for (let steps = 0; remaining > 0 && steps < 1024; steps++) {
    let increment = remaining;
    for (const candidate of increments) {
      if (remaining >= candidate) {
        increment = candidate;
        break;
      }
    }
    remaining -= increment;
    actual += increment;
    current = current === 7 ? 0 : current + 1;
    const transaction =
      (((day & 31) << 27) | ((month & 15) << 23) | (((year % 100) & 255) << 16) | (actual & 0xffff)) >>> 0;
    memory[0x34 + current] = fromU32(transaction);
  }

  if (mode === 'set') {
    actual = target;
  }
  memory[0x21] = fromU32(encodeDecodeBlock(blockChecksum(actual, 0x21)) ^ keys.session);
  memory[0x25] = fromU32(encodeDecodeBlock(blockChecksum(actual, 0x25)) ^ keys.session);
  memory[0x23] = fromU32(encodeDecodeBlock(blockChecksum(precedent, 0x23)));
  memory[0x27] = fromU32(encodeDecodeBlock(blockChecksum(precedent, 0x27)));
  memory[0x3c] = fromU32(
    encodeDecodeBlock(blockChecksum((current << 16) >>> 0, 0x3c)) ^ (value(0x07) & 0xffffff)
  );
  const operation = (value(0x12) & 0xffffff) + 1;
  const operationHigh = value(0x12) & 0xff000000;
  memory[0x12] = fromU32(blockChecksum((operationHigh | (operation & 0xffffff)) >>> 0, 0x12));

  const plan = [];
  for (let block = 0; block < 128; block++) {
    if (!memory[block] || !tagDocument.memory[block]) {
      continue;
    }
    if (memory[block].join() !== tagDocument.memory[block].join()) {
      plan.push({ block, before: [...tagDocument.memory[block]], after: [...memory[block]] });
    }
  }
  return plan;
}

const vendorStorageKey = 'chameleon-srix4k-vendors';

export function loadVendors() {
  try {
    const values = JSON.parse(localStorage.getItem(vendorStorageKey) || '[]');
    return Array.isArray(values) ? values : [];
  } catch {
    return [];
  }
}

export function saveVendors(values) {
  localStorage.setItem(vendorStorageKey, JSON.stringify(values));
}

function euro(cents) {
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')} EUR`;
}

async function writeBlocks(document, blocks, signal, progress) {
  const uid = document.card.uid;
  const device = new Device(signal);
  try {
    await device.reserve();
    for (const item of blocks) {
      if (signal?.aborted) {
        throw new Error('SRIX4K operation cancelled');
      }
      const current = await device.command(ST25TB.READ, [...uid, item.block]);
      if (current.join() !== item.before.join()) {
        throw new Error(`Block ${item.block} changed after review; no write was sent`);
      }
      progress(`Writing block 0x${item.block.toString(16).padStart(2, '0')}…`);
      const response = await device.writeCommand(ST25TB.WRITE, [
        ...uid,
        item.block,
        ...item.before,
        ...item.after
      ]);
      if (response.join() !== item.after.join()) {
        throw new Error(`Block ${item.block}: write verification failed`);
      }
      const reread = await device.command(ST25TB.READ, [...uid, item.block]);
      if (reread.join() !== item.after.join()) {
        throw new Error(`Block ${item.block}: independent readback failed`);
      }
      document.memory[item.block] = [...item.after];
    }
  } finally {
    if (device.session) {
      await device.end();
    }
  }
}

function requireWritable(document) {
  if (
    document.memory.length !== ST25TB.SRIX4K_BLOCKS ||
    document.memory.some((block) => !block || block.length !== 4)
  ) {
    throw new Error('A complete 128-block SRIX4K read is required before writing');
  }
  const info = srix4kInfo(document);
  const otp = u32(document.memory[0x06]);
  if (otp === 0 || otp === 0xffffffff) {
    throw new Error('MyKey OTP is absent; the card cannot be modified by this workflow');
  }
  if (info.protected) {
    throw new Error(`MyKey lock ID 0x${info.lock.byte.toString(16).padStart(2, '0')} protects the card`);
  }
}

async function confirmPlan(title, plan, warning) {
  const changes = plan.map(
    ({ block, before, after }) =>
      `Block ${block.toString(16).padStart(2, '0').toUpperCase()}: ` +
      `${before
        .map((byte) => byte.toString(16).padStart(2, '0'))
        .join('')
        .toUpperCase()} → ` +
      `${after
        .map((byte) => byte.toString(16).padStart(2, '0'))
        .join('')
        .toUpperCase()}`
  );
  return ask({
    title,
    message: changes.join('\n'),
    warning,
    confirmLabel: 'Write listed blocks'
  });
}

export async function openSrix4kManager(tagDocument, signal, progress) {
  if (
    !tagDocument ||
    tagDocument.card?.protocol !== 'st25tb' ||
    tagDocument.card.blocks !== ST25TB.SRIX4K_BLOCKS ||
    !tagDocument.capture?.complete ||
    tagDocument.memory.some((block) => !block || block.length !== 4)
  ) {
    throw new Error('Read all 128 SRIX4K blocks before opening management');
  }

  const dialog = globalThis.document.createElement('dialog');
  let baselineMemory = tagDocument.memory.map((block) => block && [...block]);
  dialog.className = 'app-dialog srix4k-dialog';
  dialog.innerHTML = `
    <form method="dialog">
      <h2>SRIX4K Management</h2>
      <p class="memory-hint">MyKey / COGES parser, memory tools and vendor management.</p>
      <pre id="srix4k-output" class="srix4k-output"></pre>
      <div class="dialog-actions srix4k-actions">
        <button type="button" class="secondary" data-srix="refresh">Refresh parser</button>
        <button type="button" class="secondary" data-srix="read-block">Read block…</button>
        <button type="button" class="secondary" data-srix="credit-add">Add credit…</button>
        <button type="button" class="secondary" data-srix="credit-set">Set credit…</button>
        <button type="button" class="secondary" data-srix="import-dump">Import dump…</button>
        <button type="button" class="secondary" data-srix="write-import">Write imported changes</button>
        <button type="button" class="secondary" data-srix="edit-block">Edit block…</button>
        <button type="button" class="secondary" data-srix="export-dump">Export dump</button>
        <button type="button" class="secondary" data-srix="vendor">Vendor</button>
        <button type="button" class="secondary" data-srix="reset">Reset key</button>
        <button type="button" class="primary-action" data-srix="close">Close</button>
      </div>
    </form>`;
  const output = dialog.querySelector('#srix4k-output');

  const render = () => {
    const info = srix4kInfo(tagDocument);
    output.textContent =
      `UID: ${tagDocument.card.uid
        .map((byte) => byte.toString(16).padStart(2, '0'))
        .join('')
        .toUpperCase()}\n` +
      `Memory: 128 x 4 bytes\n` +
      `Credit: ${euro(info.credit)}\n` +
      `Previous credit: ${euro(info.precedent)}\n` +
      `Operations: ${info.operation}\n` +
      `Lock ID: ${info.lock.hasLock ? `0x${info.lock.byte.toString(16).padStart(2, '0')}` : 'none'}\n` +
      `Reset: ${info.reset ? 'YES' : 'no'}\n` +
      `Vendor: 0x${srix4kVendor(tagDocument).toString(16).padStart(8, '0').toUpperCase()}` +
      `\nMaster key: 0x${info.keys.master.toString(16).padStart(8, '0')}` +
      `\nSession key: 0x${info.keys.session.toString(16).padStart(8, '0')}` +
      `\nBlock checksums: ${info.checksumValid}/${info.checksumTotal}\n` +
      `Transactions:\n` +
      info.slots
        .map(
          (slot) =>
            `${slot.index}: ${slot.used ? `${slot.year}-${String(slot.month).padStart(2, '0')}-${String(slot.day).padStart(2, '0')} ${euro(slot.cents)}` : 'empty'}`
        )
        .join('\n');
  };
  render();

  dialog.querySelector('[data-srix="refresh"]').onclick = render;
  dialog.querySelector('[data-srix="read-block"]').onclick = async () => {
    const address = await ask({
      title: 'Read SRIX4K block',
      message: 'Enter a user-memory block address from 0 to 127.',
      initial: '0',
      confirmLabel: 'Read block',
      validateInput: (text) => (/^\d+$/.test(text) && Number(text) < 128 ? '' : 'Use a block from 0 to 127')
    });
    if (address === null) {
      return;
    }
    const block = Number(address);
    const device = new Device(signal);
    try {
      await device.reserve();
      const bytes = await device.command(ST25TB.READ, [...tagDocument.card.uid, block]);
      tagDocument.memory[block] = [...bytes];
      baselineMemory[block] = [...bytes];
      render();
    } finally {
      if (device.session) {
        await device.end();
      }
    }
  };
  dialog.querySelector('[data-srix="write-import"]').onclick = async () => {
    const plan = tagDocument.memory.flatMap((after, block) => {
      const before = baselineMemory[block];
      return before && after && before.join() !== after.join()
        ? [{ block, before: [...before], after: [...after] }]
        : [];
    });
    if (!plan.length) {
      await ask({ title: 'No imported changes', message: 'Memory matches the baseline read.' });
      return;
    }
    requireWritable({ ...tagDocument, memory: baselineMemory });
    if (
      !(await confirmPlan(
        'Write imported SRIX4K changes?',
        plan,
        'The dump UID must match this card. Every block is checked against the baseline before writing.'
      ))
    ) {
      return;
    }
    await writeBlocks(tagDocument, plan, signal, progress);
    baselineMemory = tagDocument.memory.map((block) => block && [...block]);
    render();
  };
  dialog.querySelector('[data-srix="edit-block"]').onclick = async () => {
    const address = await ask({
      title: 'Select SRIX4K block',
      message: 'Enter a user-memory block address from 0 to 127.',
      initial: '0',
      confirmLabel: 'Select block',
      validateInput: (text) => (/^\d+$/.test(text) && Number(text) < 128 ? '' : 'Use a block from 0 to 127')
    });
    if (address === null) {
      return;
    }
    const index = Number(address);
    const bytes = await ask({
      title: `Edit block ${index}`,
      message: 'Enter the new value as eight hexadecimal digits.',
      initial: tagDocument.memory[index].map((byte) => byte.toString(16).padStart(2, '0')).join(''),
      confirmLabel: 'Preview block',
      validateInput: (text) => (/^[0-9a-fA-F]{8}$/.test(text) ? '' : 'Use exactly eight hexadecimal digits')
    });
    if (bytes === null) {
      return;
    }
    const after = Array.from({ length: 4 }, (_, offset) =>
      Number.parseInt(bytes.slice(offset * 2, offset * 2 + 2), 16)
    );
    const before = [...baselineMemory[index]];
    const plan = [{ block: index, before, after }];
    if (
      !(await confirmPlan(
        `Write SRIX4K block ${index}?`,
        plan,
        'Confirm the old and new values before writing.'
      ))
    ) {
      return;
    }
    requireWritable({ ...tagDocument, memory: baselineMemory });
    await writeBlocks(tagDocument, plan, signal, progress);
    baselineMemory[index] = [...after];
    baselineMemory[index] = [...after];
    render();
  };
  dialog.querySelector('[data-srix="close"]').onclick = () => dialog.close();
  dialog.querySelector('[data-srix="export-dump"]').onclick = () => {
    const bytes = new Uint8Array(8 + 128 * 4);
    bytes.set(tagDocument.card.uid);
    tagDocument.memory.forEach((block, index) => {
      if (block) {
        bytes.set(block, 8 + index * 4);
      } else {
        bytes.fill(255, 8 + index * 4, 12 + index * 4);
      }
    });
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
    const link = globalThis.document.createElement('a');
    link.href = url;
    link.download = `srix4k-${tagDocument.card.uid.map((byte) => byte.toString(16).padStart(2, '0')).join('')}.bin`;
    globalThis.document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  };
  for (const mode of ['add', 'set']) {
    dialog.querySelector(`[data-srix="credit-${mode}"]`).onclick = async () => {
      const label = mode === 'add' ? 'Cents to add' : 'Cents to set';
      const answer = await ask({
        title: mode === 'add' ? 'Add MyKey credit?' : 'Set MyKey credit?',
        message: `${label} (for example 250 = 2.50 EUR).`,
        initial: '250',
        confirmLabel: mode === 'add' ? 'Prepare add' : 'Prepare set',
        warning: 'This updates credit, precedent and transaction blocks.',
        validateInput: (value) =>
          /^\d+$/.test(value) && Number(value) <= 65535 ? '' : 'Enter a number from 0 to 65535'
      });
      if (!answer) {
        return;
      }
      const plan = srix4kCreditPlan(tagDocument, Number(answer), new Date(), mode);
      if (!plan.length) {
        render();
        return;
      }
      requireWritable({ ...tagDocument, memory: baselineMemory });
      if (
        !(await confirmPlan(
          mode === 'add' ? 'Confirm MyKey credit addition' : 'Confirm MyKey credit change',
          plan,
          'Only proceed for a card and balance you are authorized to administer.'
        ))
      ) {
        return;
      }
      await writeBlocks(tagDocument, plan, signal, progress);
      baselineMemory = tagDocument.memory.map((block) => block && [...block]);
      render();
    };
  }
  dialog.querySelector('[data-srix="vendor"]').onclick = async () => {
    requireWritable({ ...tagDocument, memory: baselineMemory });
    const vendor = await ask({
      title: 'Import vendor code',
      message: 'Enter the 32-bit vendor code as eight hexadecimal digits.',
      initial: srix4kVendor(tagDocument).toString(16).padStart(8, '0'),
      confirmLabel: 'Apply vendor',
      warning: 'Vendor data and credit encryption will be rewritten.',
      validateInput: (value) => (/^[0-9a-fA-F]{8}$/.test(value) ? '' : 'Use exactly eight hexadecimal digits')
    });
    if (!vendor) {
      return;
    }
    const code = Number.parseInt(vendor, 16) >>> 0;
    const values = loadVendors();
    const existing = values.find((entry) => entry.code === code);
    if (!existing) {
      values.push({ code, name: `0x${code.toString(16).padStart(8, '0')}` });
      saveVendors(values);
    }
    const plan = srix4kVendorImportPlan(tagDocument, code);
    if (!plan.length) {
      await ask({ title: 'Vendor unchanged', message: 'The card already has this vendor code.' });
      render();
      return;
    }
    if (
      !(await confirmPlan(
        'Confirm vendor-code import',
        plan,
        'The vendor fields and encrypted credit blocks will change.'
      ))
    ) {
      return;
    }
    await writeBlocks(tagDocument, plan, signal, progress);
    baselineMemory = tagDocument.memory.map((block) => block && [...block]);
    render();
  };
  dialog.querySelector('[data-srix="reset"]').onclick = async () => {
    requireWritable({ ...tagDocument, memory: baselineMemory });
    const plan = srix4kResetPlan(tagDocument);
    if (!plan.length) {
      render();
      return;
    }
    if (
      !(await confirmPlan(
        'Reset SRIX4K MyKey data?',
        plan,
        'This may irreversibly alter application data. Proceed only with an authorized card and verified backup.'
      ))
    ) {
      return;
    }
    await writeBlocks(tagDocument, plan, signal, progress);
    baselineMemory = tagDocument.memory.map((block) => block && [...block]);
    render();
  };
  dialog.querySelector('[data-srix="import-dump"]').onclick = () => {
    const input = globalThis.document.createElement('input');
    input.type = 'file';
    input.accept = '.bin,application/octet-stream';
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) {
        return;
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (bytes.length !== 520) {
        await ask({ title: 'Invalid dump', message: 'SRIX4K dumps must contain 520 bytes.' });
        return;
      }
      const uid = [...bytes.slice(0, 8)];
      if (uid.slice(0, 3).join() !== '208,2,3' || uid.join() !== tagDocument.card.uid.join()) {
        await ask({ title: 'Invalid SRIX4K dump', message: 'The UID is not for an SRIX4K card.' });
        return;
      }
      tagDocument.memory = Array.from({ length: 128 }, (_, index) => [
        ...bytes.slice(8 + index * 4, 12 + index * 4)
      ]);
      render();
    };
    input.click();
  };

  dialog.addEventListener('close', () => dialog.remove());
  globalThis.document.body.append(dialog);
  dialog.showModal();
  await new Promise((resolve) => dialog.addEventListener('close', resolve, { once: true }));
}
