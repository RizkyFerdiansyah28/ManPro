import { Head, Link, useForm } from '@inertiajs/react';
import ManagementLayout from '../../../components/Management/ManagementLayout';
import ManagementForm from '../../../components/Management/ManagementForm';
import ManagementPageHeader from '../../../components/Management/ManagementPageHeader';
import NavigationIcon from '../../../components/navigation/NavigationIcon';
import RoomFields from '../../../components/RoomFields';
import RoomRules from '../../../components/RoomRules';
import Button from '../../../components/ui/Button';
import StatusBadge from '../../../components/ui/StatusBadge';

const rules = [
    { icon: 'bed', title: 'Kamar VIP / pribadi', text: 'Kapasitas penghuni harus tepat satu tempat tidur.' },
    { icon: 'people', title: 'Kamar bersama', text: 'Gunakan kapasitas positif sesuai jumlah tempat tidur di kamar.' },
    { icon: 'checkCircle', title: 'Kelas layanan aktif', text: 'Pilih kelas layanan aktif untuk kamar baru.' },
];

export default function Create({ classes }) {
    const form = useForm({ code: '', name: '', service_class_id: '', capacity: '' });
    function save(event) { event.preventDefault(); form.post('/admin/rooms'); }
    return (
        <ManagementLayout brandTheme className="ui-rooms-page">
            <Head title="Tambah kamar · Silansia" />
            <ManagementPageHeader><div className="ui-management-actions">
                <div><h1 className="ui-management-title">Tambah kamar</h1><p>Kamar baru menggunakan kelas aktif dan disimpan dalam status aktif.</p></div>
                <Link href="/admin/rooms" className="ui-button ui-button--secondary"><span aria-hidden="true">←</span> Daftar kamar</Link>
            </div></ManagementPageHeader>
            <div className="ui-room-layout">
                <ManagementForm label="Tambah kamar" kind="editor" form={form} onSubmit={save}>
                    <div className="ui-room-form-heading">
                        <div><h2>Identitas dan kapasitas kamar</h2><p>Lengkapi data dasar kamar sebelum menempatkan penghuni.</p></div>
                        <StatusBadge tone="positive" className="ui-room-status">Status awal aktif</StatusBadge>
                    </div>
                    {!classes.length && <p role="alert" className="ui-management-note ui-management-note--warning">Belum ada kelas aktif. Aktifkan kelas layanan sebelum menambah kamar.</p>}
                    <RoomFields form={form} classes={classes} />
                    <div className="ui-room-form-actions">
                        <Button processing={form.processing} variant="primary" type="submit" disabled={form.processing || !classes.length}>{!form.processing && <NavigationIcon name="save" />}{form.processing ? 'Menyimpan…' : 'Simpan kamar'}</Button>
                        <Link href="/admin/rooms" className="ui-button ui-button--secondary">Batal</Link>
                    </div>
                </ManagementForm>
                <aside className="ui-room-aside">
                    <RoomRules title="Aturan kapasitas dan kelas" icon="class" items={rules} />
                    <section className="ui-room-card ui-room-after-save">
                        <span className="ui-room-heading-icon ui-room-heading-icon--warm"><NavigationIcon name="info" /></span>
                        <div><h2>Setelah disimpan</h2><p>Kamar aktif dapat dipasangkan dengan kamera atau digunakan untuk penempatan lansia yang memenuhi syarat.</p></div>
                    </section>
                </aside>
            </div>
        </ManagementLayout>
    );
}
