import { Job } from './Job';
import { Task } from '../models/Task';
import area from '@turf/area';
import { Feature, GeoJsonObject, Geometry } from 'geojson';

export class PolygonAreaJob implements Job {
    async run(task: Task): Promise<{ areaSqMeters: number }> {
        console.log(`Calculating polygon area for task ${task.taskId}...`);

        let geoJson: GeoJsonObject;
        try {
            geoJson = JSON.parse(task.geoJson) as GeoJsonObject;
        } catch (error) {
            throw new Error('Invalid GeoJSON: unable to parse JSON payload.');
        }

        const geometryType = (geoJson as Geometry).type;
        const isFeature = geoJson.type === 'Feature';
        const featureGeometryType = isFeature ? (geoJson as Feature).geometry?.type : undefined;

        const supportedGeometry = geometryType === 'Polygon' || geometryType === 'MultiPolygon';
        const supportedFeature = isFeature && (featureGeometryType === 'Polygon' || featureGeometryType === 'MultiPolygon');

        if (!supportedGeometry && !supportedFeature) {
            throw new Error('Invalid GeoJSON: expected Polygon or MultiPolygon geometry.');
        }

        const areaSqMeters = area(geoJson as any);

        if (!Number.isFinite(areaSqMeters) || areaSqMeters < 0) {
            throw new Error('Invalid GeoJSON: failed to compute a valid polygon area.');
        }

        return { areaSqMeters };
    }
}
