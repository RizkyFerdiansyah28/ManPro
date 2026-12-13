import CameraSimulationPlayer from '../Monitoring/CameraSimulationPlayer';

const cameraTime = new Intl.DateTimeFormat('id-ID', { timeStyle: 'medium', timeZone: 'Asia/Jakarta' });

export default function FamilyCameraPreview({ camera }) {
    const snapshot = new Date(camera.as_of ?? '');
    const time = Number.isFinite(snapshot.getTime()) ? `${cameraTime.format(snapshot)} WIB` : null;

    return <section className="ui-family-section ui-family-camera-player" aria-labelledby="family-camera-heading">
        <CameraSimulationPlayer simulation={camera} mediaPath={camera.media_path} placeholder
            heading={<h2 id="family-camera-heading">Video simulasi CCTV</h2>}
            overlay={<div className="ui-family-cctv__overlay">
                {camera.name && <span>{camera.name}</span>}
                {time && <time dateTime={camera.as_of} aria-label={`Waktu data kamera ${time}`}>{time}</time>}
            </div>} />
    </section>;
}
