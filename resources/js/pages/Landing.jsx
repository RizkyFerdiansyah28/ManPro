import { Head, Link } from '@inertiajs/react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import Brand from '../components/Brand';
import NavigationIcon from '../components/navigation/NavigationIcon';
import Button from '../components/ui/Button';
import careConversation from '../../images/landing-care-conversation.jpg';
import '../../css/landing.css';

const landingSections = [
    ['fitur', 'Fitur', 'dashboard'],
    ['paket', 'Paket layanan', 'class'],
    ['pendaftaran', 'Pendaftaran', 'people'],
    ['portal', 'Portal', 'home'],
    ['faq', 'FAQ', 'info'],
];

const features = [
    ['bed', 'Penghuni, layanan, dan kamar', 'Informasi penghuni, penanggung jawab, paket, dan penempatan kamar tercatat dalam satu sistem.'],
    ['shield', 'Pemantauan keselamatan', 'Petugas melihat rekaman dan antrean dugaan jatuh. Perawat memeriksa kejadian, mencatat tindakan, dan menyelesaikan insiden.'],
    ['bell', 'Notifikasi dan riwayat insiden', 'Keluarga dapat melihat pemberitahuan di portal setelah Perawat memverifikasi kejadian jatuh dan identitas lansia.'],
    ['resident', 'Laporan Gait', 'Lihat rekap observasi berjalan yang dapat dikaitkan dengan lansia. Frekuensi laporan mengikuti paket, dan hasilnya berupa kategori aktivitas.'],
    ['video', 'Simulasi CCTV kamar', 'Video MP4 yang disiapkan Admin dapat dilihat petugas dan Keluarga yang memiliki hak akses untuk kamar VIP.'],
    ['invoice', 'Tagihan dan pembayaran', 'Keluarga melihat tagihan dan mengunggah bukti pembayaran simulasi. Admin memeriksa bukti untuk menyetujui atau menolak pengajuan.'],
];

const portals = [
    ['class', 'Admin', 'Mengelola akun, data lansia, kelas layanan, kamar, dan kamera. Meninjau pembayaran, mengaktifkan layanan, serta menempatkan penghuni.'],
    ['shield', 'Perawat', 'Memantau kamar dan rekaman, mengakui dugaan jatuh, memverifikasi kejadian, serta mencatat tindak lanjut.'],
    ['people', 'Keluarga', 'Melihat profil lansia yang terhubung, status layanan dan kamar, tagihan, serta manfaat pemantauan sesuai paket.'],
];

const packageLabels = { vip: 'VIP / Kelas 1', class_2: 'Kelas 2', class_3: 'Kelas 3' };

const highlights = [
    ['3 portal', 'Admin, Perawat, Keluarga'],
    ['3 kelas kamar', 'VIP, Kelas 2, Kelas 3'],
    ['Pemantauan', 'Insiden, Gait, dan CCTV'],
];

const onboarding = [
    ['Datang dan daftar bersama Admin', 'Keluarga datang ke panti. Admin membuat atau menggunakan akun Keluarga yang sudah ada, lalu mencatat lansia dan menghubungkannya dengan akun tersebut.'],
    ['Sepakati paket dan tanggal mulai', 'Admin mengonfirmasi kelas layanan dan tanggal mulai yang disepakati. Sistem menerbitkan tagihan pertama dengan tarif bulanan penuh berdasarkan tarif kelas saat konfirmasi.'],
    ['Masuk dan ajukan pembayaran simulasi', 'Gunakan akun dari Admin untuk membuka tagihan. Pilih QR atau Virtual Account simulasi, lalu unggah bukti pembayaran sintetis melalui portal.'],
    ['Tunggu pemeriksaan dan aktivasi', 'Admin memeriksa bukti. Setelah tagihan Lunas, Admin mengaktifkan layanan dan menempatkan lansia di kamar yang sesuai kelas dan kapasitas. Statusnya dapat dicek dari portal Keluarga.'],
];

const questions = [
    ['Bagaimana saya mendapat akun?', 'Hubungi Admin panti untuk mendapatkan akun. Akun Keluarga dan Perawat dibuat oleh Admin, dan pendaftaran lansia dilakukan tatap muka.'],
    ['Berapa tarif tiap paket?', 'Tanyakan tarif yang berlaku kepada Admin panti. Setelah paket disepakati, Keluarga dapat melihat nominal dan periode pada tagihan di portal.'],
    ['Bisakah satu akun Keluarga melihat beberapa lansia?', 'Bisa. Setiap lansia yang terhubung dengan akun tampil di portal. Paket, tagihan, dan hak akses dinilai untuk masing-masing lansia.'],
    ['Mengapa laporan Gait kadang kosong?', 'Laporan hanya memuat observasi yang tersimpan dan dapat dikaitkan dengan lansia yang dipilih. Observasi di kamar bersama bisa tetap tercatat pada tingkat kamar jika penghuninya tidak dapat diidentifikasi.'],
    ['Apa yang terjadi jika bukti pembayaran ditolak?', 'Keluarga dapat membaca alasannya pada riwayat pengajuan, lalu mengirim bukti pengganti sesuai petunjuk di halaman tagihan.'],
    ['Kenapa CCTV VIP kadang tidak bisa diputar?', 'Pemutaran memerlukan layanan dan masa tinggal aktif, kamera yang sedang aktif, sumber video yang tersedia, serta hak akses untuk lansia tersebut. Kamera yang sedang nonaktif tidak menayangkan video.'],
    ['Apakah transaksi dan pemantauan di sini nyata?', 'QR dan Virtual Account hanya untuk simulasi dan tidak mengirim dana. CCTV memakai klip MP4. Hasil observasi Gait merupakan ringkasan aktivitas dan tidak digunakan untuk diagnosis. Integrasi model AI nyata belum diverifikasi.'],
];

function packageBenefits(plan) {
    const incidentRows = plan.instant_verified_emergency && plan.verified_incident_summary
        ? [['Notifikasi darurat dan riwayat insiden terverifikasi', true]]
        : [
            ['Notifikasi darurat setelah verifikasi', plan.instant_verified_emergency],
            ['Riwayat insiden terverifikasi', plan.verified_incident_summary],
        ];
    const gaitRows = plan.monthly_gait_report && plan.weekly_gait_report
        ? [['Rekap Gait bulanan dan mingguan', true], ['Laporan Gait harian', plan.daily_gait_report]]
        : [
            ['Rekap Gait bulanan', plan.monthly_gait_report],
            ...(!plan.weekly_gait_report && !plan.daily_gait_report
                ? [['Laporan Gait mingguan dan harian', false]]
                : [['Rekap Gait mingguan', plan.weekly_gait_report], ['Laporan Gait harian', plan.daily_gait_report]]),
        ];

    return [
        ['Pemantauan keselamatan dan notifikasi petugas', true],
        ...incidentRows,
        ...gaitRows,
        ['CCTV simulasi untuk Keluarga', plan.family_live_cctv],
    ];
}

function ServicePackages({ servicePackages }) {
    return <section id="paket" aria-labelledby="landing-packages" className="ui-landing__section ui-landing__section--cream" data-landing-reveal-group="">
        <div className="ui-landing__container">
            <h2 id="landing-packages">Paket kamar dan manfaat layanan</h2>
            <p className="ui-landing__lead">Bandingkan tipe kamar dan manfaat untuk Keluarga. Admin panti mengonfirmasi pilihan paket, tarif yang berlaku, dan rencana tanggal mulai saat pendaftaran.</p>
            <div className="ui-landing__packages">
                {Object.entries(packageLabels).map(([code, name]) => {
                    const plan = servicePackages[code];
                    const titleId = 'landing-package-' + code;

                    return <article key={code} aria-labelledby={titleId} className={`ui-landing__package${code === 'vip' ? ' ui-landing__package--vip' : ''}`} data-landing-reveal="">
                        <header>
                            <div className="ui-landing__package-heading">
                                <h3 id={titleId}>{name}</h3>
                                {code === 'vip' && <span className="ui-landing__package-badge">Terlengkap</span>}
                            </div>
                            <p>{plan.room_type === 'private' ? 'Kamar privat · Tepat 1 penghuni' : 'Kamar bersama · Sesuai kapasitas kamar'}</p>
                        </header>
                        <ul className="ui-landing__benefits">
                            {packageBenefits(plan).map(([label, included]) => <li key={label}>
                                {included
                                    ? <NavigationIcon name="checkCircle" />
                                    : <span className="ui-landing__benefit-unavailable" aria-hidden="true" />}
                                <span>{included ? label : `${label} tidak termasuk`}</span>
                            </li>)}
                        </ul>
                    </article>;
                })}
            </div>
            <p className="ui-landing__package-note">Akses mengikuti hubungan akun Keluarga dengan lansia, layanan yang berlaku, dan ketersediaan sumber data. Pemutaran CCTV juga memerlukan masa tinggal aktif di kamar privat dengan kamera aktif.</p>
        </div>
    </section>;
}

function LandingHeader() {
    const headerRef = useRef(null);
    const navRef = useRef(null);
    const menuButtonRef = useRef(null);
    const [activeSection, setActiveSection] = useState('');
    const [menuOpen, setMenuOpen] = useState(false);

    useEffect(() => {
        if (!menuOpen) return;

        const button = menuButtonRef.current;
        const menu = navRef.current.parentElement;
        const desktop = window.matchMedia('(min-width: 48rem)');
        const onDesktop = ({ matches }) => { if (matches) setMenuOpen(false); };
        const onPointerDown = ({ target }) => {
            if (!menu.contains(target) && !button.contains(target)) setMenuOpen(false);
        };
        const onEscape = (event) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            setMenuOpen(false);
            button.focus();
        };

        desktop.addEventListener('change', onDesktop);
        document.addEventListener('pointerdown', onPointerDown);
        document.addEventListener('keydown', onEscape);
        return () => {
            desktop.removeEventListener('change', onDesktop);
            document.removeEventListener('pointerdown', onPointerDown);
            document.removeEventListener('keydown', onEscape);
        };
    }, [menuOpen]);

    useLayoutEffect(() => {
        const header = headerRef.current;
        const nav = navRef.current;
        const landing = header.closest('.ui-landing');
        const links = new Map([...nav.querySelectorAll('a')].map(link => [link.hash.slice(1), link]));
        const sections = landingSections.map(([id]) => document.getElementById(id)).reverse();
        const initialHash = window.location.hash;
        const initialSection = sections.find(section => '#' + section.id === initialHash);
        const initialNavigation = new AbortController();
        let current = '';
        let followingAnchor = false;
        let idleTimer = 0;
        let frame = 0;

        function select(id, remeasure = false) {
            if (id === current && !remeasure) return;
            current = id;
            setActiveSection(id);
            const link = links.get(id);
            if (!link) return;
            nav.style.setProperty('--landing-nav-x', `${link.offsetLeft}px`);
            nav.style.setProperty('--landing-nav-y', `${link.offsetTop}px`);
            nav.style.setProperty('--landing-nav-width', `${link.offsetWidth}px`);
            nav.style.setProperty('--landing-nav-height', `${link.offsetHeight}px`);
        }

        function syncSection(remeasure = false) {
            const atEnd = window.scrollY > 0 && window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2;
            const readingLine = header.getBoundingClientRect().bottom + 8;
            const section = atEnd ? sections[0] : sections.find(item => item.getBoundingClientRect().top <= readingLine);
            select(section?.id ?? '', remeasure);
        }

        function waitForScrollToSettle() {
            window.clearTimeout(idleTimer);
            idleTimer = window.setTimeout(() => {
                followingAnchor = false;
                syncSection();
            }, 160);
        }

        function followAnchor(hash) {
            const id = hash.slice(1);
            followingAnchor = links.has(id);
            if (followingAnchor) {
                select(id);
                waitForScrollToSettle();
            } else {
                window.clearTimeout(idleTimer);
                syncSection();
            }
        }

        function onScroll() {
            if (followingAnchor) {
                waitForScrollToSettle();
            } else if (!frame) {
                frame = window.requestAnimationFrame(() => {
                    frame = 0;
                    if (!followingAnchor) syncSection();
                });
            }
        }

        function onAnchorClick(event) {
            if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            const link = event.target.closest('a[href^="#"]');
            if (link) followAnchor(link.hash);
        }

        const onHashChange = () => followAnchor(window.location.hash);
        const onResize = () => {
            landing.style.setProperty('--landing-header-offset', `${header.offsetHeight}px`);
            if (followingAnchor) select(current, true);
            else syncSection(true);
        };
        const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(onResize);
        for (const element of [header, nav, ...links.values()]) observer?.observe(element);

        onResize();
        onHashChange();
        if (initialSection && performance.getEntriesByType('navigation')[0]?.type === 'navigate') {
            // Inertia can render the anchor before fonts settle and the sticky offset is final.
            const alignInitialSection = async () => {
                await document.fonts.ready;
                if (!initialNavigation.signal.aborted && window.location.hash === initialHash) {
                    onResize();
                    initialSection.scrollIntoView({ behavior: 'instant' });
                    onHashChange();
                }
                initialNavigation.abort();
            };
            for (const event of ['pointerdown', 'wheel', 'keydown']) {
                window.addEventListener(event, () => initialNavigation.abort(), { passive: true, signal: initialNavigation.signal });
            }
            if (document.readyState === 'complete') alignInitialSection();
            else window.addEventListener('load', alignInitialSection, { once: true, signal: initialNavigation.signal });
        }
        landing.addEventListener('click', onAnchorClick);
        window.addEventListener('hashchange', onHashChange);
        window.addEventListener('resize', onResize);
        window.addEventListener('scroll', onScroll, { passive: true });
        return () => {
            initialNavigation.abort();
            observer?.disconnect();
            landing.removeEventListener('click', onAnchorClick);
            window.removeEventListener('hashchange', onHashChange);
            window.removeEventListener('resize', onResize);
            window.removeEventListener('scroll', onScroll);
            window.clearTimeout(idleTimer);
            window.cancelAnimationFrame(frame);
        };
    }, []);

    return <header className="ui-landing__header" ref={headerRef} onBlur={event => {
        if (menuOpen && event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setMenuOpen(false);
    }}>
        <div className="ui-landing__container ui-landing__nav">
            <Brand />
            <Button ref={menuButtonRef} variant="secondary" className="ui-landing__menu-toggle"
                aria-controls="landing-menu" aria-expanded={menuOpen} aria-label={menuOpen ? 'Tutup menu navigasi' : 'Buka menu navigasi'}
                onClick={() => setMenuOpen(open => !open)}>
                <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none">
                    <path d={menuOpen ? 'm6 6 12 12M18 6 6 18' : 'M4 6h16M4 12h16M4 18h16'}
                        stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
                </svg>
            </Button>
            <div id="landing-menu" className="ui-landing__menu" data-open={menuOpen}>
                <div className="ui-landing__menu-heading" aria-hidden="true">
                    <span>Navigasi halaman</span>
                    <span>{`${landingSections.length} bagian`}</span>
                </div>
                <nav aria-label="Navigasi beranda" className="ui-landing__nav-links" ref={navRef}>
                    <span className="ui-landing__nav-indicator" aria-hidden="true" />
                    {landingSections.map(([id, label, icon]) => <a
                        key={id}
                        href={`#${id}`}
                        aria-current={activeSection === id ? 'location' : undefined}
                        onClick={() => setMenuOpen(false)}
                    >
                        <span className="ui-landing__menu-icon"><NavigationIcon name={icon} /></span>
                        <span>{label}</span>
                        <span className="ui-landing__menu-icon ui-landing__menu-chevron"><NavigationIcon name="expand" /></span>
                    </a>)}
                </nav>
                <div className="ui-landing__menu-footer">
                    <p className="ui-landing__menu-hint">Masuk sesuai peran akun Admin, Perawat, atau Keluarga.</p>
                    <Link href="/login" className="ui-button ui-button--secondary ui-landing__menu-login" onClick={() => setMenuOpen(false)}>
                        <span>Masuk<span className="ui-landing__menu-login-label"> ke SILANSIA</span></span>
                        <span className="ui-landing__menu-icon" aria-hidden="true">→</span>
                    </Link>
                </div>
            </div>
        </div>
    </header>;
}

export default function Landing({ servicePackages }) {
    const landing = useRef(null);

    useEffect(() => {
        if (!window.IntersectionObserver || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

        const targets = [...landing.current.querySelectorAll('[data-landing-reveal]')];
        const order = new Map(targets.map((target, index) => [target, index]));
        const observer = new IntersectionObserver((entries) => {
            const nextByGroup = new Map();
            const visible = entries.filter(({ isIntersecting }) => isIntersecting)
                .sort((first, second) => order.get(first.target) - order.get(second.target));

            for (const { target } of visible) {
                const group = target.closest('[data-landing-reveal-group]');
                const index = nextByGroup.get(group) ?? 0;
                target.style.setProperty('--landing-motion-index', index);
                target.dataset.landingReveal = 'entered';
                nextByGroup.set(group, index + 1);
                observer.unobserve(target);
            }
        }, { rootMargin: '0px 0px 16px 0px' });

        for (const target of targets) {
            // Keep content already on screen visible, including after anchor or history navigation.
            if (target.getBoundingClientRect().top < window.innerHeight) continue;
            target.dataset.landingReveal = 'pending';
            observer.observe(target);
        }

        return () => {
            observer.disconnect();
            for (const target of targets) {
                target.dataset.landingReveal = '';
                target.style.removeProperty('--landing-motion-index');
            }
        };
    }, []);

    return <div ref={landing} className="ui-theme-silansia ui-landing">
        <Head title="SILANSIA · Pemantauan dan layanan panti lansia">
            <meta head-key="description" name="description" content="SILANSIA membantu Admin, Perawat, dan Keluarga mengelola informasi layanan serta pemantauan lansia." />
        </Head>
        <a href="#konten" className="ui-skip-link">Langsung ke konten</a>
        <LandingHeader />

        <main id="konten" tabIndex={-1}>
            <section aria-labelledby="landing-title" className="ui-landing__hero">
                <div className="ui-landing__container ui-landing__hero-grid">
                    <div className="ui-landing__intro">
                        <p className="ui-landing__tagline" lang="en" data-landing-hero="" style={{ '--landing-motion-index': 0 }}>Care with Warmth, Monitor with Trust.</p>
                        <h1 id="landing-title" data-landing-hero="" style={{ '--landing-motion-index': 1 }}>Perawatan lansia, lebih terhubung.</h1>
                        <p data-landing-hero="" style={{ '--landing-motion-index': 2 }}>SILANSIA membantu panti mengelola layanan lansia, mendukung pemantauan oleh Perawat, dan memberi Keluarga akses ke informasi penghuni yang menjadi tanggung jawabnya.</p>
                        <div className="ui-landing__actions" data-landing-hero="" style={{ '--landing-motion-index': 3 }}>
                            <Link href="/login" className="ui-button ui-button--primary">Masuk ke SILANSIA <span aria-hidden="true">→</span></Link>
                            <a href="#paket" className="ui-button ui-button--secondary">Bandingkan paket</a>
                        </div>
                    </div>
                    <div className="ui-landing__visual">
                        <img src={careConversation} alt="Ilustrasi lansia dan perawat berbincang sambil bergandengan tangan" width="1536" height="1024" fetchPriority="high" data-landing-hero="" style={{ '--landing-motion-index': 4 }} />
                        <dl className="ui-landing__highlights">
                            {highlights.map(([label, description], index) => <div key={label} data-landing-hero="" style={{ '--landing-motion-index': index + 5 }}>
                                <dt>{label}</dt>
                                <dd>{description}</dd>
                            </div>)}
                        </dl>
                    </div>
                </div>
            </section>

            <section id="fitur" aria-labelledby="landing-features" className="ui-landing__section" data-landing-reveal-group="">
                <div className="ui-landing__container">
                    <h2 id="landing-features">Layanan dan pemantauan</h2>
                    <p className="ui-landing__lead">Dari informasi penghuni hingga pemantauan keselamatan dan tagihan, setiap portal menampilkan informasi dan tindakan sesuai perannya.</p>
                    <ul className="ui-landing__features">
                        {features.map(([icon, title, description]) => <li key={title} data-landing-reveal="">
                            <span className="ui-landing__icon"><NavigationIcon name={icon} /></span>
                            <div><h3>{title}</h3><p>{description}</p></div>
                        </li>)}
                    </ul>
                </div>
            </section>

            <ServicePackages servicePackages={servicePackages} />

            <section id="pendaftaran" aria-labelledby="landing-onboarding" className="ui-landing__section" data-landing-reveal-group="">
                <div className="ui-landing__container">
                    <h2 id="landing-onboarding">Dari pendaftaran hingga layanan aktif</h2>
                    <ol className="ui-landing__steps">
                        {onboarding.map(([title, description], index) => <li key={title} data-landing-reveal="">
                            <span className="ui-landing__step-number" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
                            <div><h3>{title}</h3><p>{description}</p></div>
                        </li>)}
                    </ol>
                    <div className="ui-landing__billing" data-landing-reveal="">
                        <span className="ui-landing__icon"><NavigationIcon name="invoice" /></span>
                        <div>
                            <h3>Siklus tagihan dan masa tenggang</h3>
                            <p>Tagihan mengikuti tanggal mulai layanan. Sebagai contoh periode, layanan yang mulai 25 November mencakup 25 November hingga 24 Desember. Siklus berikutnya mulai 25 Desember.</p>
                            <p>Jatuh tempo adalah 7 hari kalender setelah tanggal terbit, lalu ada masa tenggang 3 hari kalender. Jika masih ada tunggakan yang relevan, manfaat CCTV dan laporan Gait untuk lansia tersebut dapat dibatasi mulai pukul 00.00 WIB pada hari berikutnya. Pembayaran terverifikasi dapat memulihkan akses selama tidak ada tunggakan relevan lain.</p>
                            <p>Pengajuan yang menunggu pemeriksaan atau ditolak tidak memperpanjang masa tenggang. Profil dasar, tagihan, dan informasi insiden yang memenuhi syarat tetap dapat diakses. Pemantauan keselamatan dan penanganan insiden oleh petugas tetap berjalan terlepas dari status tagihan.</p>
                        </div>
                    </div>
                </div>
            </section>

            <section id="portal" aria-labelledby="landing-portals" className="ui-landing__section ui-landing__section--cream" data-landing-reveal-group="">
                <div className="ui-landing__container">
                    <h2 id="landing-portals">Satu pintu masuk, tiga portal</h2>
                    <p className="ui-landing__lead">Akun Perawat dan Keluarga dibuat oleh Admin panti. Setelah masuk, SILANSIA membuka portal sesuai peran akun Anda.</p>
                    <ul className="ui-landing__portals">
                        {portals.map(([icon, role, description]) => <li key={role} data-landing-reveal="">
                            <span className="ui-landing__icon"><NavigationIcon name={icon} /></span>
                            <h3>{role}</h3>
                            <p>{description}</p>
                        </li>)}
                    </ul>
                    <div className="ui-landing__portal-action">
                        <Link href="/login" className="ui-button ui-button--primary">Masuk ke portal <span aria-hidden="true">→</span></Link>
                    </div>
                </div>
            </section>

            <section id="faq" aria-labelledby="landing-faq" className="ui-landing__section">
                <div className="ui-landing__container">
                    <h2 id="landing-faq">Pertanyaan yang sering diajukan</h2>
                    <div className="ui-landing__faq">
                        {questions.map(([question, answer]) => <details key={question}>
                            <summary>{question}<span className="ui-landing__faq-toggle" aria-hidden="true" /></summary>
                            <p>{answer}</p>
                        </details>)}
                    </div>
                </div>
            </section>
        </main>

        <footer className="ui-landing__footer">
            <div className="ui-landing__container ui-landing__footer-content">
                <Brand subtitle="Layanan panti lansia" />
                <p>Prototipe akademik · Video CCTV dan pembayaran menggunakan simulasi.</p>
            </div>
        </footer>
    </div>;
}
