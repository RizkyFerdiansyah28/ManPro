import CameraSimulationPlayer from '../Monitoring/CameraSimulationPlayer';

export default function FamilyCameraPreview({ camera, residentId }) {
    return <section className="ui-family-section" aria-labelledby="family-camera-heading">
        <h2 id="family-camera-heading">Video simulasi CCTV</h2>
        <CameraSimulationPlayer simulation={camera} family mediaPath={camera.media_path}
            refreshPath={`/keluarga/residents/${residentId}/camera`} />
    </section>;
}
