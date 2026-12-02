import { useId, useState } from 'react';
import formatPrice from '../../utils/formatPrice';
import { simulationQrImage, simulationReferences } from '../../utils/payments/simulation';
import { Fact } from '../Billing/InvoiceParts';

export default function SimulatedPaymentMethods({ invoice }) {
    const id = useId();
    const [method, setMethod] = useState('qr');
    const reference = simulationReferences(invoice);
    if (!reference) return null;

    return <section className="ui-management-panel space-y-4" aria-labelledby={id + '-title'}>
        <h2 id={id + '-title'} className="ui-management-section-title">Metode pembayaran simulasi</h2>
        <p>Pilih metode untuk latihan. Tidak ada tagihan yang dibayar dengan memindai QR atau menyalin kode VA ini.</p>
        <dl className="ui-management-facts">
            <Fact label="Referensi tagihan"><span className="break-all">{invoice.number}</span></Fact>
            <Fact label="Nominal simulasi">{formatPrice(invoice.amount)}</Fact>
        </dl>
        <fieldset className="space-y-2">
            <legend className="ui-field-label">Pilihan metode</legend>
            <label className="ui-management-choice"><input type="radio" className="ui-management-choice-control" name={id}
                checked={method === 'qr'} onChange={() => setMethod('qr')} /> <span>QR pembayaran simulasi</span></label>
            <label className="ui-management-choice"><input type="radio" className="ui-management-choice-control" name={id}
                checked={method === 'va'} onChange={() => setMethod('va')} /> <span>Virtual Account simulasi</span></label>
        </fieldset>
        {method === 'qr' ? <div className="space-y-2">
            <img src={simulationQrImage(reference.qr)} alt="QR yang berisi teks referensi simulasi tagihan" className="block h-40 w-40 max-w-full" />
            <p>Pindai dengan pembaca QR biasa untuk melihat referensi demo.</p>
            <code className="break-all">{reference.qr}</code>
        </div> : <div className="space-y-2">
            <p>Salin identifier berikut untuk simulasi pencatatan. Kode ini hanya berlaku sebagai referensi demo SILANSIA.</p>
            <code className="break-all">{reference.va}</code>
        </div>}
        {invoice.simulation_proof_png && <div className="space-y-2">
            <p>Untuk demo, unduh PNG sampel yang dikenali scanner akademik. Pilih berkas tersebut di formulir bukti dan kirim untuk diperiksa Admin.</p>
            <a href={`data:image/png;base64,${invoice.simulation_proof_png}`} download="silansia-bukti-simulasi.png" className="ui-management-link">Unduh bukti simulasi (PNG)</a>
        </div>}
    </section>;
}
