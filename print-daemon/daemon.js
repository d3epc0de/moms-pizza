const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFile } = require('child_process');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const { createClient } = require('@supabase/supabase-js');
const escpos = require('escpos');
const { usb } = require('usb');

const IS_WINDOWS = process.platform === 'win32';
const WIN_USBPRINT_SCRIPT = path.join(__dirname, 'windows-usbprint.ps1');

const ARGS = new Set(process.argv.slice(2));
const LIST_USB_ONLY = ARGS.has('--list-usb');
const TEST_PRINT_ONLY = ARGS.has('--test-print');
const FLUSH_PENDING = ARGS.has('--flush-pending');

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const PRINTER_VID = process.env.PRINTER_VID;
const PRINTER_PID = process.env.PRINTER_PID;
const LINE_WIDTH = parseInt(process.env.PRINTER_WIDTH || '32', 10) || 32; // 32 chars = 58mm
const PRINTER_FONT = (process.env.PRINTER_FONT || 'a').toLowerCase() === 'b' ? 'b' : 'a';
const FEED_LINES = parseInt(process.env.PRINTER_FEED_LINES || '6', 10) || 6;
const JOB_DELAY_MS = parseInt(process.env.PRINTER_JOB_DELAY_MS || '2500', 10) || 2500;

const IFACE_CLASS_PRINTER = 0x07;

const PAYMENT_METHOD_NAMES = {
  cash: 'Efectivo',
  nequi: 'Nequi',
  card: 'Tarjeta',
  transfer: 'Transferencia',
};

function parseHexId(value) {
  if (!value) return null;
  const cleaned = value.trim().replace(/^0x/i, '');
  const parsed = parseInt(cleaned, 16);
  return Number.isNaN(parsed) ? null : parsed;
}

function formatHex(num) {
  return '0x' + Number(num || 0).toString(16).padStart(4, '0');
}

function cleanText(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[¡¿]/g, '')
    .replace(/[—–]/g, '-')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'");
}

function formatCOP(amount) {
  const rounded = Math.round(Number(amount) || 0);
  const abs = Math.abs(rounded).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return rounded < 0 ? `-$${abs}` : `$${abs}`;
}

function divider(char = '-') {
  return char.repeat(LINE_WIDTH);
}

function formatPair(left, right) {
  const l = cleanText(left);
  const r = cleanText(right);
  const space = LINE_WIDTH - l.length - r.length;
  if (space >= 1) {
    return l + ' '.repeat(space) + r;
  }
  // Never truncate product names on 58mm paper: put full name on line 1 and right-aligned price on line 2
  const pad = Math.max(0, LINE_WIDTH - r.length);
  return `${l}\n${' '.repeat(pad)}${r}`;
}

function isPrinterDevice(device) {
  try {
    const configs = device.configurations || [];
    for (const cfg of configs) {
      for (const iface of cfg.interfaces || []) {
        for (const alt of iface.alternates || []) {
          if (alt.interfaceClass === IFACE_CLASS_PRINTER) {
            return true;
          }
        }
      }
    }
  } catch {
    return false;
  }
  return false;
}

function runPowerShellUsbPrint(args) {
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', WIN_USBPRINT_SCRIPT, ...args],
      { windowsHide: true, timeout: 15000 },
      (err, stdout, stderr) => {
        if (err) {
          reject(new Error((stderr || stdout || err.message).trim()));
          return;
        }
        resolve((stdout || '').trim());
      }
    );
  });
}

async function listWindowsUsbPrintDevices() {
  if (!IS_WINDOWS || !fs.existsSync(WIN_USBPRINT_SCRIPT)) return [];
  try {
    const out = await runPowerShellUsbPrint(['-Action', 'list']);
    if (!out) return [];
    const parsed = JSON.parse(out);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [];
  }
}

async function writeViaWindowsUsbPrint(buffer) {
  const tmpFile = path.join(os.tmpdir(), `moms-pizza-escpos-${Date.now()}-${Math.random().toString(16).slice(2)}.bin`);
  fs.writeFileSync(tmpFile, buffer);
  try {
    const args = ['-Action', 'write', '-FilePath', tmpFile];
    if (PRINTER_VID) args.push('-VendorId', PRINTER_VID);
    if (PRINTER_PID) args.push('-ProductId', PRINTER_PID);
    await runPowerShellUsbPrint(args);
  } finally {
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch {
      // ignore temp cleanup error
    }
  }
}

async function listUsbDevices() {
  const devices = await usb.getDevices();
  console.log(`\nDispositivos USB detectados (libusb/WebUSB): ${devices.length}`);
  if (devices.length === 0) {
    console.log('  (Ninguno. Verifica cable USB o permisos.)');
  }
  devices.forEach((d, idx) => {
    const printerTag = isPrinterDevice(d) ? ' [IMPRESORA]' : '';
    let name = 'Sin nombre';
    try {
      name = [d.manufacturerName, d.productName].filter(Boolean).join(' ') || 'Sin nombre';
    } catch {
      name = '(nombre no disponible - driver Windows)';
    }
    console.log(`  ${idx + 1}. VID=${formatHex(d.vendorId)} PID=${formatHex(d.productId)} | ${name}${printerTag}`);
  });

  if (IS_WINDOWS) {
    const winPrinters = await listWindowsUsbPrintDevices();
    console.log(`\nImpresoras Windows (usbprint.sys directo, sin Zadig): ${winPrinters.length}`);
    winPrinters.forEach((p, idx) => {
      const status = p.connected ? 'CONECTADA' : 'DESCONECTADA';
      console.log(`  ${idx + 1}. VID=${p.vid} PID=${p.pid} | ${status}`);
    });
  }

  console.log('\nCopia PRINTER_VID y PRINTER_PID en print-daemon/.env si deseas fijar un dispositivo especifico.\n');
}

async function findPrinterDevice() {
  const vid = parseHexId(PRINTER_VID);
  const pid = parseHexId(PRINTER_PID);

  if (vid !== null && pid !== null) {
    const device = await usb.findDeviceByIds(vid, pid);
    if (!device) {
      throw new Error(`No se encontro impresora USB con VID=${formatHex(vid)} PID=${formatHex(pid)}`);
    }
    return device;
  }

  const devices = await usb.getDevices();
  const printerDevice = devices.find(isPrinterDevice);
  if (printerDevice) {
    return printerDevice;
  }

  throw new Error(
    `No se detecto ninguna impresora USB (clase 0x07). Dispositivos vistos: ${devices.length}. ` +
    'Ejecuta "npm run list-usb" y configura PRINTER_VID / PRINTER_PID en .env.'
  );
}

class WebUSBPrinterAdapter {
  constructor(device) {
    this.device = device;
    this.endpointNumber = null;
    this.interfaceNumber = null;
  }

  async openAsync() {
    await this.device.open();

    if (!this.device.configuration && this.device.configurations && this.device.configurations.length > 0) {
      await this.device.selectConfiguration(this.device.configurations[0].configurationValue);
    }

    const interfaces = (this.device.configuration && this.device.configuration.interfaces) || [];
    let selectedIface = null;
    let selectedAlt = null;

    // Prefer USB Printer Class (0x07) with an OUT endpoint
    for (const iface of interfaces) {
      for (const alt of iface.alternates || []) {
        const outEp = (alt.endpoints || []).find((ep) => ep.direction === 'out');
        if (outEp && alt.interfaceClass === IFACE_CLASS_PRINTER) {
          selectedIface = iface;
          selectedAlt = alt;
          this.endpointNumber = outEp.endpointNumber;
          break;
        }
      }
      if (selectedIface) break;
    }

    // Fallback: any interface with an OUT endpoint (for printers using vendor-specific class 0xFF)
    if (!selectedIface) {
      for (const iface of interfaces) {
        for (const alt of iface.alternates || []) {
          const outEp = (alt.endpoints || []).find((ep) => ep.direction === 'out');
          if (outEp) {
            selectedIface = iface;
            selectedAlt = alt;
            this.endpointNumber = outEp.endpointNumber;
            break;
          }
        }
        if (selectedIface) break;
      }
    }

    if (!selectedIface || this.endpointNumber === null) {
      await this.device.close().catch(() => {});
      throw new Error('No se encontro interfaz/endpoint de salida (OUT) en la impresora USB');
    }

    this.interfaceNumber = selectedIface.interfaceNumber;
    await this.device.claimInterface(this.interfaceNumber);
    if (selectedAlt && selectedAlt.alternateSetting !== undefined && selectedIface.alternate.alternateSetting !== selectedAlt.alternateSetting) {
      await this.device.selectAlternateInterface(this.interfaceNumber, selectedAlt.alternateSetting).catch(() => {});
    }
  }

  write(data, callback) {
    const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
    this.device
      .transferOut(this.endpointNumber, buffer)
      .then((res) => {
        if (res && res.status && res.status !== 'ok') {
          callback && callback(new Error(`USB transferOut status: ${res.status}`));
          return;
        }
        callback && callback(null);
      })
      .catch((err) => {
        callback && callback(err);
      });
  }

  close(callback) {
    const cleanup = async () => {
      try {
        if (this.interfaceNumber !== null) {
          await this.device.releaseInterface(this.interfaceNumber).catch(() => {});
        }
      } finally {
        await this.device.close().catch(() => {});
      }
    };
    cleanup()
      .then(() => callback && callback(null))
      .catch((err) => callback && callback(err));
  }
}

function renderJobToPrinter(printer, jobType, payload) {
  const safePayload = payload || {};
  const items = Array.isArray(safePayload.items) ? safePayload.items : [];
  const orderNumber = (safePayload.order_number ?? '').toString().padStart(3, '0');
  const typeText = safePayload.service_type === 'to_go' ? 'DOMICILIO' : 'LOCAL';
  const customerInfo = cleanText(safePayload.table_number || safePayload.customer_info || 'N/A');
  const waiterName = cleanText(safePayload.waiter_name || '');
  const orderDate = cleanText(safePayload.order_date || new Date().toLocaleString('es-CO'));

  // Reset printer state so size/bold/align never bleed from a previous ticket
  printer.buffer.write('\x1b\x40');
  printer.font(PRINTER_FONT).size(0, 0).align('ct').style('b');

  if (jobType === 'kitchen_ticket') {
    printer
      .text('COMANDA COCINA')
      .text(`[ ${typeText} ]`)
      .style('normal')
      .align('lt')
      .text(`Orden: #${orderNumber}`)
      .text(`Cliente/Mesa: ${customerInfo}`)
      .text(`Mesero: ${waiterName}`)
      .text(`Fecha: ${orderDate}`)
      .text(divider('-'));

    items.forEach((item) => {
      const qty = Number(item.quantity) || 1;
      printer.style('b').text(`${qty}x ${cleanText(item.name)}`);

      if (Array.isArray(item.modifiers)) {
        item.modifiers.forEach((mod) => {
          const modName = typeof mod === 'string' ? mod : mod.name;
          if (modName) {
            printer.style('normal').text(`  - ${cleanText(modName)}`);
          }
        });
      }
      if (item.notes) {
        printer.style('normal').text(`  Nota: ${cleanText(item.notes)}`);
      }
    });

    printer
      .text(divider('-'))
      .align('ct')
      .style('normal')
      .text('Fin de comanda');
    return;
  }

  if (jobType === 'customer_receipt') {
    const businessName = cleanText(safePayload.business_name || "Mom's Pizza");
    const subtitle = cleanText(safePayload.subtitle || 'Recibo de Consumo');
    const receiptFooter = cleanText(safePayload.receipt_footer || 'Gracias por su compra!');
    const taxRate = safePayload.tax_rate !== undefined ? Number(safePayload.tax_rate) : 0;
    const taxLabel = cleanText(safePayload.tax_label || 'Impuesto');
    const showTax = safePayload.show_tax === true && taxRate > 0;
    const discount = Number(safePayload.discount) || 0;
    const paymentMethodRaw = safePayload.payment_method || 'cash';
    const paymentMethod = cleanText(PAYMENT_METHOD_NAMES[paymentMethodRaw] || paymentMethodRaw);

    printer
      .text(businessName.toUpperCase())
      .style('normal')
      .text(subtitle)
      .text(divider('-'))
      .align('lt')
      .text(`Orden: #${orderNumber}`)
      .text(`Tipo: ${typeText}`)
      .text(`Cliente/Mesa: ${customerInfo}`)
      .text(`Cajero: ${waiterName}`)
      .text(`Fecha: ${orderDate}`)
      .text(divider('-'))
      .style('b')
      .text(formatPair('DESCRIPCION', 'TOTAL'))
      .style('normal');

    let calculatedSubtotal = 0;

    items.forEach((item) => {
      const qty = Number(item.quantity) || 1;
      const unitPrice = Number(item.unit_price) || 0;
      const baseTotal = qty * unitPrice;
      calculatedSubtotal += baseTotal;

      printer.text(formatPair(`${qty}x ${item.name}`, formatCOP(baseTotal)));

      if (Array.isArray(item.modifiers)) {
        item.modifiers.forEach((mod) => {
          if (typeof mod === 'string') {
            printer.text(`  - ${cleanText(mod)}`);
            return;
          }
          const modPrice = Number(mod.price) || 0;
          if (modPrice > 0) {
            const modTotal = modPrice * qty;
            calculatedSubtotal += modTotal;
            printer.text(formatPair(`  - ${mod.name}`, formatCOP(modTotal)));
          } else if (mod.name) {
            printer.text(`  - ${cleanText(mod.name)}`);
          }
        });
      }
    });

    const netSubtotal = Math.max(0, calculatedSubtotal - discount);
    const computedTax = showTax ? Math.round(netSubtotal * (taxRate / 100)) : 0;
    const hasExplicitTotal = safePayload.total_amount !== undefined && safePayload.total_amount !== null;
    const total = hasExplicitTotal ? Number(safePayload.total_amount) : netSubtotal + computedTax;

    printer.text(divider('-'));

    if (discount > 0) {
      printer.text(formatPair('Descuento:', `-${formatCOP(discount)}`));
    }
    if (showTax) {
      printer.text(formatPair('Subtotal:', formatCOP(netSubtotal)));
      printer.text(formatPair(`${taxLabel} (${taxRate}%):`, formatCOP(computedTax)));
    }

    printer
      .style('b')
      .text(formatPair('TOTAL A PAGAR:', formatCOP(total)))
      .style('normal')
      .text(divider('-'))
      .text(formatPair('Medio de pago:', paymentMethod));

    if (safePayload.amount_received !== undefined && safePayload.amount_received !== null) {
      printer.text(formatPair('Recibido:', formatCOP(safePayload.amount_received)));
    }
    if (safePayload.change_given !== undefined && safePayload.change_given !== null) {
      printer.text(formatPair('Cambio:', formatCOP(safePayload.change_given)));
    }

    printer
      .text(divider('-'))
      .align('ct')
      .style('b')
      .text(receiptFooter)
      .style('normal');
    return;
  }

  throw new Error(`Tipo de trabajo no soportado: ${jobType}`);
}

function buildEscPosBuffer(jobType, payload) {
  const dummyAdapter = { write() {}, close(cb) { cb && cb(); } };
  const printer = new escpos.Printer(dummyAdapter, { width: LINE_WIDTH });
  renderJobToPrinter(printer, jobType, payload);
  // Advance paper clearly past the tear bar + full cut command for printers with auto-cutter
  printer.cut(false, FEED_LINES);
  return printer.buffer.flush();
}

async function sendToUsbPrinter(jobType, payload) {
  const buf = buildEscPosBuffer(jobType, payload);

  // Try direct WebUSB first (works natively on Linux/Raspberry Pi and on Windows with WinUSB/Zadig)
  try {
    const device = await findPrinterDevice();
    const adapter = new WebUSBPrinterAdapter(device);
    await adapter.openAsync();

    await new Promise((resolve, reject) => {
      adapter.write(buf, (writeErr) => {
        adapter.close(() => {
          if (writeErr) reject(writeErr);
          else resolve();
        });
      });
    });
    return;
  } catch (webUsbErr) {
    // On Windows with standard usbprint.sys driver, write raw ESC/POS directly via CreateFileW (no Zadig needed)
    if (IS_WINDOWS && fs.existsSync(WIN_USBPRINT_SCRIPT)) {
      await writeViaWindowsUsbPrint(buf);
      return;
    }
    throw webUsbErr;
  }
}

async function runCliOnly() {
  if (LIST_USB_ONLY) {
    await listUsbDevices();
    return true;
  }

  if (TEST_PRINT_ONLY) {
    console.log('[Prueba] Enviando ticket de prueba a la impresora USB...');
    await sendToUsbPrinter('kitchen_ticket', {
      order_number: 999,
      service_type: 'here',
      table_number: 'PRUEBA USB',
      waiter_name: 'Print Daemon',
      order_date: new Date().toLocaleString('es-CO'),
      items: [
        {
          name: 'Ticket de Prueba 58mm',
          quantity: 1,
          modifiers: [{ name: 'Conexion USB OK' }],
          notes: 'Mom\'s Pizza POS listo para imprimir',
        },
      ],
    });
    console.log('[Prueba] Ticket enviado correctamente.');
    return true;
  }

  return false;
}

async function main() {
  if (await runCliOnly()) {
    return;
  }

  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || SUPABASE_URL.includes('your-project-id')) {
    console.error('[Error] Configura SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY reales en print-daemon/.env');
    process.exit(1);
  }

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

  // Sequential queue lock so simultaneous jobs (e.g. kitchen_ticket + customer_receipt) never collide on USB
  const jobQueue = [];
  const seenJobIds = new Set();
  let isProcessing = false;

  async function updateJobStatus(jobId, status, errorMsg = null) {
    try {
      const { error } = await supabase
        .from('print_jobs')
        .update({
          status,
          printed_at: status === 'printed' ? new Date().toISOString() : null,
          error_message: errorMsg,
        })
        .eq('id', jobId);
      if (error) {
        console.error(`[Error] Update en Supabase fallo para ${jobId}:`, error.message);
      }
    } catch (e) {
      console.error(`[Error] Excepcion actualizando ${jobId}:`, e.message);
    }
  }

  async function processQueue() {
    if (isProcessing) return;
    isProcessing = true;

    while (jobQueue.length > 0) {
      const job = jobQueue.shift();
      console.log(`\n[Imprimiendo] ID: ${job.id} | Tipo: ${job.job_type}`);
      try {
        await sendToUsbPrinter(job.job_type, job.payload);
        console.log(`[Exito] Trabajo ${job.id} impreso.`);
        await updateJobStatus(job.id, 'printed');
      } catch (err) {
        console.error(`[Error] Fallo impresion (Job ${job.id}):`, err.message);
        await updateJobStatus(job.id, 'failed', err.message);
      }

      // Pause briefly between consecutive tickets so manual tear-off / auto-cutter separates them cleanly
      if (jobQueue.length > 0 && JOB_DELAY_MS > 0) {
        await new Promise((resolve) => setTimeout(resolve, JOB_DELAY_MS));
      }
    }

    isProcessing = false;
  }

  function enqueueJob(job) {
    if (!job || !job.id || seenJobIds.has(job.id)) return;
    seenJobIds.add(job.id);
    if (seenJobIds.size > 500) {
      const oldest = seenJobIds.values().next().value;
      seenJobIds.delete(oldest);
    }
    jobQueue.push(job);
    processQueue();
  }

  console.log("Iniciando Mom's Pizza Print Daemon (USB silencioso)...");
  console.log(`Ancho configurado: ${LINE_WIDTH} caracteres | VID=${PRINTER_VID || 'auto'} PID=${PRINTER_PID || 'auto'}`);

  // Check printer presence on startup (warning only; keeps listening if printer is turned on later)
  try {
    const dev = await findPrinterDevice();
    console.log(`[Impresora] Detectada: VID=${formatHex(dev.vendorId)} PID=${formatHex(dev.productId)}`);
  } catch (err) {
    console.warn(`[Aviso] ${err.message}`);
    console.warn('[Aviso] El daemon seguira escuchando y reintentara al llegar cada trabajo.');
  }

  // Check existing pending jobs
  const { data: pendingJobs, error: pendingErr } = await supabase
    .from('print_jobs')
    .select('*')
    .eq('status', 'pending')
    .order('created_at', { ascending: true });

  if (pendingErr) {
    console.error('[Error] No se pudieron consultar trabajos pendientes:', pendingErr.message);
  } else if (pendingJobs && pendingJobs.length > 0) {
    if (FLUSH_PENDING) {
      console.log(`[Cola] Procesando ${pendingJobs.length} trabajo(s) pendiente(s) previo(s)...`);
      pendingJobs.forEach(enqueueJob);
    } else {
      console.log(
        `[Aviso] Hay ${pendingJobs.length} trabajo(s) pendiente(s) anteriores. ` +
        'Para imprimirlos usa: npm run flush-pending'
      );
    }
  }

  supabase
    .channel('public:print_jobs')
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'print_jobs' }, (payload) => {
      const newJob = payload.new;
      if (newJob && newJob.status === 'pending') {
        enqueueJob(newJob);
      }
    })
    .subscribe((status, err) => {
      if (status === 'SUBSCRIBED') {
        console.log('[Realtime] Conectado exitosamente a print_jobs. Esperando comandas...');
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        console.error(`[Realtime] Estado: ${status}`, err ? err.message : '');
      }
    });
}

main().catch((err) => {
  console.error('[Fatal]', err.message);
  process.exit(1);
});
