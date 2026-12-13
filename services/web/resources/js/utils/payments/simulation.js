import qrcode from 'qrcode-generator';
import { uuid } from '../billing/contracts.js';

export function simulationReferences(invoice) {
    if (invoice.charge_kind !== 'initial_package' || !uuid(invoice.id)) return null;
    const id = invoice.id.toUpperCase();
    return { qr: `SILANSIA DEMO REF ${id}`, va: `DEMO-VA-${id}` };
}

export function simulationQrImage(text) {
    const qr = qrcode(0, 'M');
    qr.addData(text, 'Alphanumeric');
    qr.make();
    return qr.createDataURL(5);
}
