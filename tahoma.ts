import axios from 'axios';
import {
    TahomaGarageDoor,
    TahomaShutter,
    TahomaStats,
    TahomaTemperatureSensor,
} from './types';

const OVERKIZ_BASE_URL = 'https://ha101-1.overkiz.com/enduser-mobile-web/enduserAPI';
const REQUEST_TIMEOUT_MS = 15_000;

interface OverkizState {
    name: string;
    type: number;
    value: unknown;
}

interface OverkizDevice {
    label: string;
    deviceURL: string;
    controllableName: string;
    uiClass?: string;
    available?: boolean;
    enabled?: boolean;
    states?: OverkizState[];
}

function getStateValue<T = unknown>(device: OverkizDevice, stateName: string): T | undefined {
    const found = device.states?.find((s) => s.name === stateName);
    return found?.value as T | undefined;
}

function parseOpenClosed(value: unknown): 'open' | 'closed' | 'unknown' {
    if (value === 'open' || value === 'closed') {
        return value;
    }
    return 'unknown';
}

export class TahomaClient {
    private sessionCookie: string | null = null;

    constructor(
        private readonly email: string,
        private readonly password: string
    ) {}

    private async login(): Promise<string> {
        const params = new URLSearchParams();
        params.append('userId', this.email);
        params.append('userPassword', this.password);

        const res = await axios.post(`${OVERKIZ_BASE_URL}/login`, params.toString(), {
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
            },
            timeout: REQUEST_TIMEOUT_MS,
            validateStatus: () => true,
        });

        if (res.status !== 200) {
            const detail = typeof res.data === 'object' ? JSON.stringify(res.data) : String(res.data);
            throw new Error(`Somfy Overkiz login failed (HTTP ${res.status}): ${detail}`);
        }

        const setCookies = res.headers['set-cookie'];
        if (!setCookies || setCookies.length === 0) {
            throw new Error('Somfy Overkiz login succeeded but no session cookie was returned.');
        }

        this.sessionCookie = setCookies.map((c) => c.split(';')[0]).join('; ');
        return this.sessionCookie;
    }

    private async fetchDevices(): Promise<OverkizDevice[]> {
        if (!this.sessionCookie) {
            await this.login();
        }

        let res = await axios.get<OverkizDevice[]>(`${OVERKIZ_BASE_URL}/setup/devices`, {
            headers: {
                Cookie: this.sessionCookie!,
            },
            timeout: REQUEST_TIMEOUT_MS,
            validateStatus: () => true,
        });

        // Re-authenticate once if the cached session expired
        if (res.status === 401 || res.status === 403) {
            this.sessionCookie = null;
            await this.login();
            res = await axios.get<OverkizDevice[]>(`${OVERKIZ_BASE_URL}/setup/devices`, {
                headers: {
                    Cookie: this.sessionCookie!,
                },
                timeout: REQUEST_TIMEOUT_MS,
                validateStatus: () => true,
            });
        }

        if (res.status !== 200 || !Array.isArray(res.data)) {
            const detail = typeof res.data === 'object' ? JSON.stringify(res.data) : String(res.data);
            throw new Error(`Somfy Overkiz setup/devices failed (HTTP ${res.status}): ${detail}`);
        }

        return res.data;
    }

    async fetchStats(): Promise<TahomaStats> {
        const devices = await this.fetchDevices();

        // Map battery discrete levels from RemoteController devices by trimmed lowercase name
        const remoteBatteries = new Map<string, string>();
        for (const d of devices) {
            if (d.uiClass === 'RemoteController') {
                const battery = getStateValue<string>(d, 'core:BatteryDiscreteLevelState');
                if (battery) {
                    remoteBatteries.set(d.label.trim().toLowerCase(), battery);
                }
            }
        }

        const temperatures: TahomaTemperatureSensor[] = [];
        const shutters: TahomaShutter[] = [];
        const garageDoors: TahomaGarageDoor[] = [];

        for (const d of devices) {
            const name = d.label.trim();
            const online = d.available !== false;

            const tempVal = getStateValue<number>(d, 'core:TemperatureState');
            if (typeof tempVal === 'number' && Number.isFinite(tempVal)) {
                temperatures.push({
                    id: d.deviceURL,
                    name,
                    temperature: Math.round(tempVal * 100) / 100,
                    online,
                    batteryLevel: remoteBatteries.get(name.toLowerCase()),
                });
            }

            if (d.uiClass === 'RollerShutter') {
                const closureRaw = getStateValue<number>(d, 'core:ClosureState');
                const openClosed = parseOpenClosed(getStateValue<string>(d, 'core:OpenClosedState'));
                const closure =
                    typeof closureRaw === 'number' && Number.isFinite(closureRaw)
                        ? Math.max(0, Math.min(100, Math.round(closureRaw)))
                        : openClosed === 'closed'
                          ? 100
                          : 0;
                shutters.push({
                    id: d.deviceURL,
                    name,
                    closure,
                    openClosed,
                    online,
                });
            }

            if (d.uiClass === 'GarageDoor') {
                garageDoors.push({
                    id: d.deviceURL,
                    name,
                    openClosed: parseOpenClosed(getStateValue<string>(d, 'core:OpenClosedState')),
                    online,
                });
            }
        }

        return {
            fetchedAt: new Date().toISOString(),
            temperatures,
            shutters,
            garageDoors,
        };
    }
}
