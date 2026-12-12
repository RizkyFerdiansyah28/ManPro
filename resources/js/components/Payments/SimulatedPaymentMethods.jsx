import { useId, useState } from 'react';
import NavigationIcon from '../navigation/NavigationIcon';
import { simulationQrImage, simulationReferences } from '../../utils/payments/simulation';

export default function SimulatedPaymentMethods({ invoice }) {
    const id = useId();
    const [method, setMethod] = useState('qr');
    const reference = simulationReferences(invoice);
    if (!reference) return null;

    return <section className="ui-management-panel ui-family-payment__methods" aria-labelledby={id + '-title'}>
        <div className="ui-family-payment__panel-heading">
            <h2 id={id + '-title'} className="ui-management-section-title">Metode pembayaran simulasi</h2>
            <p>Pilih metode untuk latihan. Tidak ada tagihan yang dibayar dengan memindai QR atau menyalin kode VA ini.</p>
        </div>
        <fieldset className="ui-family-payment__choices">
            <legend className="sr-only">Pilihan metode</legend>
            <label className="ui-management-choice"><input type="radio" className="ui-management-choice-control" name={id}
                checked={method === 'qr'} onChange={() => setMethod('qr')} /> <span>QR pembayaran simulasi</span></label>
            <label className="ui-management-choice"><input type="radio" className="ui-management-choice-control" name={id}
                checked={method === 'va'} onChange={() => setMethod('va')} /> <span>Virtual Account simulasi</span></label>
        </fieldset>
        {method === 'qr' ? <div className="ui-family-payment__reference ui-family-payment__reference--qr">
            <img src={simulationQrImage(reference.qr)} alt="QR yang berisi teks referensi simulasi tagihan" />
            <div>
                <p>Pindai dengan pembaca QR biasa untuk melihat referensi demo.</p>
                <code>{reference.qr}</code>
            </div>
        </div> : <div className="ui-family-payment__reference">
            <p>Salin identifier berikut untuk simulasi pencatatan. Kode ini hanya berlaku sebagai referensi demo SILANSIA.</p>
            <code>{reference.va}</code>
        </div>}
        {invoice.simulation_proof_png && <div className="ui-family-payment__download">
            <p>Unduh sampel PNG untuk scanner akademik.</p>
            <a href={`data:image/png;base64,${invoice.simulation_proof_png}`} download="silansia-bukti-simulasi.png" className="ui-button ui-button--secondary" aria-label="Unduh bukti simulasi (PNG)"><NavigationIcon name="download" /> Unduh PNG</a>
        </div>}
    </section>;
}
