import axios from 'axios';
import {
    TahomaCommandName,
    TahomaExecuteRequest,
    TahomaExecuteResponse,
    TahomaGarageDoor,
    TahomaShutter,
    TahomaStats,
    TahomaTemperatureSensor,
} from './types';

const OVERKIZ_BASE_URL = 'https://ha101-1.overkiz.com/enduser-mobile-web/enduserAPI';
const REQUEST_TIMEOUT_MS = 15_000;
const DEFAULT_GARAGE_PARTIAL_ALIAS = '55305';

interface OverkizState {
    name: string;
    type: number;
    value: unknown;
}

interface OverkizAttribute {
    name: string;
    type: number;
    value: unknown;
}

interface OverkizAlias {
    id?: string;
    type?: string;
}

interface OverkizDevice {
    label: string;
    deviceURL: string;
    controllableName: string;
    uiClass?: string;
    available?: boolean;
    enabled?: boolean;
    states?: OverkizState[];
    attributes?: OverkizAttribute[];
}

function getStateValue<T = unknown>(device: OverkizDevice, stateName: string): T | undefined {
    const found = device.states?.find((s) => s.name === stateName);
    return found?.value as T | undefined;
}

function getAttributeValue<T = unknown>(device: OverkizDevice, attrName: string): T | undefined {
    const found = device.attributes?.find((a) => a.name === attrName);
    return found?.value as T | undefined;
}

function normalizeName(value: string): string {
    return value
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();
}

function isUpstairsShutter(device: OverkizDevice): boolean {
    if (device.uiClass !== 'RollerShutter') return false;
    const norm = normalizeName(device.label);
    return norm.includes('parent') || norm.includes('thomas') || norm.includes('clara');
}

function getPartialAliasId(device: OverkizDevice): string | undefined {
    const aliases = getAttributeValue<OverkizAlias[]>(device, 'core:SupportedAliases');
    if (Array.isArray(aliases)) {
        const partial = aliases.find((a) => a?.type === 'partial' && typeof a.id === 'string');
        if (partial?.id) return partial.id;
    }
    return device.controllableName === 'io:DynamicGarageDoor'
        ? DEFAULT_GARAGE_PARTIAL_ALIAS
        : undefined;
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
                const partialAliasId = getPartialAliasId(d);
                const reachedAliases = getStateValue<string[]>(d, 'core:ReachedAliasesState');
                const isPartial =
                    Boolean(partialAliasId) &&
                    Array.isArray(reachedAliases) &&
                    reachedAliases.includes(partialAliasId!);
                garageDoors.push({
                    id: d.deviceURL,
                    name,
                    openClosed: parseOpenClosed(getStateValue<string>(d, 'core:OpenClosedState')),
                    online,
                    partialAliasId,
                    isPartial,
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

    async executeCommand(request: TahomaExecuteRequest): Promise<TahomaExecuteResponse> {
        const devices = await this.fetchDevices();

        let targetDevices: OverkizDevice[] = [];
        if (request.target === 'upstairs') {
            targetDevices = devices.filter(isUpstairsShutter);
        } else if (request.target === 'all-shutters') {
            targetDevices = devices.filter((d) => d.uiClass === 'RollerShutter');
        } else if (request.target === 'garage') {
            targetDevices = devices.filter((d) => d.uiClass === 'GarageDoor');
        } else if (Array.isArray(request.deviceIds) && request.deviceIds.length > 0) {
            const allowedIds = new Set(request.deviceIds);
            targetDevices = devices.filter(
                (d) =>
                    allowedIds.has(d.deviceURL) &&
                    (d.uiClass === 'RollerShutter' || d.uiClass === 'GarageDoor')
            );
        }

        if (targetDevices.length === 0) {
            throw new Error('Aucun équipement TaHoma correspondant trouvé.');
        }

        const buildCommand = (device: OverkizDevice, cmd: TahomaCommandName): { name: string; parameters: unknown[] } => {
            if (device.uiClass === 'GarageDoor') {
                if (cmd === 'partial' || cmd === 'my') {
                    const aliasId = getPartialAliasId(device) ?? DEFAULT_GARAGE_PARTIAL_ALIAS;
                    return { name: 'goToAlias', parameters: [aliasId] };
                }
                if (cmd === 'open' || cmd === 'close' || cmd === 'stop') {
                    return { name: cmd, parameters: [] };
                }
                throw new Error(`Commande "${cmd}" non supportée sur la porte de garage.`);
            }

            if (device.uiClass === 'RollerShutter') {
                if (cmd === 'setClosure') {
                    if (typeof request.closure !== 'number' || !Number.isFinite(request.closure)) {
                        throw new Error('Le paramètre "closure" (0-100) est requis pour setClosure.');
                    }
                    const clamped = Math.max(0, Math.min(100, Math.round(request.closure)));
                    return { name: 'setClosure', parameters: [clamped] };
                }
                if (cmd === 'open' || cmd === 'close' || cmd === 'stop' || cmd === 'my') {
                    return { name: cmd, parameters: [] };
                }
                throw new Error(`Commande "${cmd}" non supportée sur un volet roulant.`);
            }

            throw new Error(`Type d'équipement non pilotable: ${device.uiClass ?? 'inconnu'}`);
        };

        const actions = targetDevices.map((device) => ({
            deviceURL: device.deviceURL,
            commands: [buildCommand(device, request.command)],
        }));

        const deviceNames = targetDevices.map((d) => d.label.trim());
        const label = `Solar UI: ${request.command} (${deviceNames.join(', ')})`.slice(0, 120);
        const payload = { label, actions };

        if (!this.sessionCookie) {
            await this.login();
        }

        let res = await axios.post<{ execId?: string }>(`${OVERKIZ_BASE_URL}/exec/apply`, payload, {
            headers: {
                Cookie: this.sessionCookie!,
                'Content-Type': 'application/json',
            },
            timeout: REQUEST_TIMEOUT_MS,
            validateStatus: () => true,
        });

        if (res.status === 401 || res.status === 403) {
            this.sessionCookie = null;
            await this.login();
            res = await axios.post<{ execId?: string }>(`${OVERKIZ_BASE_URL}/exec/apply`, payload, {
                headers: {
                    Cookie: this.sessionCookie!,
                    'Content-Type': 'application/json',
                },
                timeout: REQUEST_TIMEOUT_MS,
                validateStatus: () => true,
            });
        }

        if (res.status !== 200 || !res.data?.execId) {
            const detail = typeof res.data === 'object' ? JSON.stringify(res.data) : String(res.data);
            throw new Error(`Somfy Overkiz exec/apply failed (HTTP ${res.status}): ${detail}`);
        }

        return {
            execId: res.data.execId,
            label,
            command: request.command,
            deviceCount: targetDevices.length,
            deviceNames,
        };
    }
}
