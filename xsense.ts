import axios, { AxiosInstance } from 'axios';
import { CognitoAuth, StorageAdapter } from 'amazon-cognito-identity-js';
import { createCognitoServerAuth } from 'amazon-cognito-identity-js/server';
import { createHash, createHmac } from 'crypto';
import { XSenseSensor, XSenseStats } from './types';

const API_HOST = 'https://api.x-sense-iot.com';
const CLIENT_TYPE = '1';
const APP_VERSION = 'v1.22.0_20240914.1';
const APP_CODE = '1220';

const STH_MODELS = new Set(['STH51', 'STH0A', 'STH0B', 'STH0C']);

interface ClientInfo {
    clientId: string;
    clientSecret: string;
    cgtRegion: string;
    userPoolId: string;
}

interface AwsCredentials {
    accessKeyId: string;
    secretAccessKey: string;
    sessionToken: string;
    expirationMs: number;
}

interface XSenseHouseRaw {
    houseId: string;
    houseName: string;
    houseRegion: string;
    mqttRegion: string;
    mqttServer: string;
}

interface XSenseDeviceRaw {
    deviceId: string;
    deviceSn: string;
    deviceName: string;
    deviceType: string;
    roomId?: string;
    status?: Record<string, any>;
}

interface XSenseStationRaw {
    stationId: string;
    stationSn: string;
    stationName: string;
    category: string;
    onLine?: boolean;
    devices?: XSenseDeviceRaw[];
}

function sha256Hex(data: string | Buffer): string {
    return createHash('sha256').update(data).digest('hex');
}

function hmacSha256(key: string | Buffer, data: string): Buffer {
    return createHmac('sha256', key).update(data, 'utf8').digest();
}

function toFiniteNumber(val: unknown): number | undefined {
    if (typeof val === 'number' && Number.isFinite(val)) return val;
    if (typeof val === 'string' && val.trim() !== '') {
        const parsed = Number(val);
        if (Number.isFinite(parsed)) return parsed;
    }
    return undefined;
}

function toBatteryPercent(batInfo?: number): number | undefined {
    if (batInfo === undefined) return undefined;
    if (batInfo >= 0 && batInfo <= 3) {
        return Math.round((batInfo / 3) * 100);
    }
    return Math.min(100, Math.max(0, Math.round(batInfo)));
}

/**
 * Signs an AWS IoT Data Plane HTTP request using AWS Signature Version 4.
 * Mirrors xsense/aws_signer.py from python-xsense.
 */
function signAwsIotRequest(
    method: 'GET' | 'POST',
    fullUrl: string,
    region: string,
    baseHeaders: Record<string, string>,
    creds: AwsCredentials,
    body?: string
): Record<string, string> {
    const parsed = new URL(fullUrl);
    const service = 'iotdata';
    const algorithm = 'AWS4-HMAC-SHA256';

    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.slice(0, 8);
    const scope = `${dateStamp}/${region}/${service}/aws4_request`;

    const allHeaders: Record<string, string> = {
        ...baseHeaders,
        host: parsed.host,
        'x-amz-date': amzDate,
        'x-amz-security-token': creds.sessionToken,
    };

    const sortedHeaders = Object.entries(allHeaders)
        .map(([k, v]) => [k.toLowerCase(), v.trim()] as [string, string])
        .sort(([a], [b]) => a.localeCompare(b));

    const canonicalHeaders = sortedHeaders.map(([k, v]) => `${k}:${v}`).join('\n');
    const signedHeaders = sortedHeaders.map(([k]) => k).join(';');

    const sortedQuery = Array.from(parsed.searchParams.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
        .join('&');

    const payloadHash = sha256Hex(body ?? '');
    const canonicalRequest = [
        method,
        parsed.pathname,
        sortedQuery,
        canonicalHeaders,
        '',
        signedHeaders,
        payloadHash,
    ].join('\n');

    const stringToSign = [
        algorithm,
        amzDate,
        scope,
        sha256Hex(canonicalRequest),
    ].join('\n');

    const kDate = hmacSha256(`AWS4${creds.secretAccessKey}`, dateStamp);
    const kRegion = hmacSha256(kDate, region);
    const kService = hmacSha256(kRegion, service);
    const kSigning = hmacSha256(kService, 'aws4_request');
    const signature = createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

    return {
        ...baseHeaders,
        'X-Amz-Date': amzDate,
        'X-Amz-Security-Token': creds.sessionToken,
        Authorization: `${algorithm} Credential=${creds.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    };
}

function createMemoryStorage(): StorageAdapter {
    const store = new Map<string, string>();
    return {
        getItem: async (key: string) => store.get(key) ?? null,
        setItem: async (key: string, value: string) => {
            store.set(key, value);
        },
        removeItem: async (key: string) => {
            store.delete(key);
        },
    };
}

export class XSenseClient {
    private readonly email: string;
    private readonly password: string;
    private readonly http: AxiosInstance;

    private clientInfo: ClientInfo | null = null;
    private clientSecret: Buffer | null = null;
    private cognitoAuth: CognitoAuth | null = null;
    private accessToken: string | null = null;
    private awsCreds: AwsCredentials | null = null;

    constructor(email: string, password: string) {
        this.email = email;
        this.password = password;
        this.http = axios.create({
            baseURL: API_HOST,
            headers: { 'Content-Type': 'application/json' },
            timeout: 15000,
        });
    }

    private decodeSecret(encoded: string): Buffer {
        const buf = Buffer.from(encoded, 'base64');
        return buf.subarray(4, buf.length - 1);
    }

    private calculateMac(data: Record<string, any>): string {
        if (!this.clientSecret) throw new Error('X-Sense client secret not initialized');

        const values: string[] = [];
        for (const key of Object.keys(data)) {
            const value = data[key];
            if (Array.isArray(value)) {
                if (value.length > 0 && typeof value[0] === 'string') {
                    values.push(...value);
                } else {
                    values.push(JSON.stringify(value));
                }
            } else if (typeof value === 'object' && value !== null) {
                values.push(JSON.stringify(value));
            } else if (value !== undefined && value !== null) {
                values.push(String(value));
            }
        }

        const md5 = createHash('md5');
        md5.update(Buffer.from(values.join(''), 'utf8'));
        md5.update(this.clientSecret);
        return md5.digest('hex');
    }

    private async apiCall<T>(
        bizCode: string,
        data: Record<string, any> = {},
        unauth = false,
        isRetry = false
    ): Promise<T> {
        const payload = {
            ...data,
            clientType: CLIENT_TYPE,
            mac: unauth ? 'abcdefg' : this.calculateMac(data),
            appVersion: APP_VERSION,
            bizCode,
            appCode: APP_CODE,
        };

        const headers: Record<string, string> = {};
        if (!unauth) {
            await this.ensureAuthenticated();
            if (this.accessToken) {
                headers['Authorization'] = this.accessToken;
            }
        }

        const response = await this.http.post('/app', payload, { headers });
        const body = response.data;

        if (body?.reCode !== 200) {
            const msg = String(body?.reMsg || 'Unknown X-Sense API error');
            if (!unauth && !isRetry && (msg.includes('NotAuthorized') || msg.includes('Session') || body?.reCode === 401)) {
                console.warn(`X-Sense session expired (${msg}), re-authenticating...`);
                this.accessToken = null;
                this.awsCreds = null;
                await this.login();
                return this.apiCall<T>(bizCode, data, unauth, true);
            }
            throw new Error(`X-Sense API error (bizCode ${bizCode}): ${msg} (reCode=${body?.reCode})`);
        }

        return body.reData as T;
    }

    private async fetchClientInfo(): Promise<ClientInfo> {
        if (this.clientInfo) return this.clientInfo;

        const data = await this.apiCall<ClientInfo>('101001', {}, true);
        this.clientInfo = data;
        this.clientSecret = this.decodeSecret(data.clientSecret);

        const serverAuth = createCognitoServerAuth({
            userPoolId: data.userPoolId,
            clientId: data.clientId,
            clientSecret: this.clientSecret.toString('utf8'),
        });
        this.cognitoAuth = serverAuth.forRequest(createMemoryStorage());

        return data;
    }

    public async login(): Promise<void> {
        await this.fetchClientInfo();
        const auth = this.cognitoAuth!;

        try {
            await auth.signOut();
        } catch {
            // Ignore if not previously signed in
        }

        const out = await auth.signIn({
            username: this.email,
            password: this.password,
        });

        if (!out.isSignedIn) {
            throw new Error(`X-Sense Cognito login incomplete (nextStep=${out.nextStep?.signInStep})`);
        }

        const session = await auth.fetchAuthSession();
        const token = session.tokens?.accessToken?.toString();
        if (!token) {
            throw new Error('X-Sense Cognito login succeeded but no access token was returned');
        }
        this.accessToken = token;
    }

    private async ensureAuthenticated(): Promise<void> {
        if (!this.cognitoAuth || !this.accessToken) {
            await this.login();
            return;
        }

        try {
            const session = await this.cognitoAuth.fetchAuthSession();
            const token = session.tokens?.accessToken?.toString();
            if (token) {
                this.accessToken = token;
                return;
            }
        } catch (err) {
            console.warn('X-Sense Cognito session fetch failed, re-logging in:', (err as Error).message);
        }

        await this.login();
    }

    private async getAwsCredentials(): Promise<AwsCredentials> {
        if (this.awsCreds && this.awsCreds.expirationMs - Date.now() > 5 * 60 * 1000) {
            return this.awsCreds;
        }

        const raw = await this.apiCall<any>('101003', { userName: this.email });
        const parsedExp = Date.parse(raw.expiration);
        this.awsCreds = {
            accessKeyId: raw.accessKeyId,
            secretAccessKey: raw.secretAccessKey,
            sessionToken: raw.sessionToken,
            expirationMs: Number.isFinite(parsedExp) ? parsedExp : Date.now() + 45 * 60 * 1000,
        };
        return this.awsCreds;
    }

    private async getThingShadow(
        mqttRegion: string,
        stationType: string,
        stationSn: string,
        page: string
    ): Promise<Record<string, any> | null> {
        const creds = await this.getAwsCredentials();
        let typename = stationType || '';
        if (typename === 'SBS10') typename = '';
        if (typename === 'XC04-WX' || typename === 'SC07-WX') typename += '-';

        const url = `https://${mqttRegion}.x-sense-iot.com/things/${typename}${stationSn}/shadow?name=${encodeURIComponent(page)}`;
        const baseHeaders: Record<string, string> = {
            'Content-Type': 'application/x-amz-json-1.0',
            'User-Agent': 'aws-sdk-iOS/2.26.5 iOS/17.3 fr_FR',
        };
        const signedHeaders = signAwsIotRequest('GET', url, mqttRegion, baseHeaders, creds);

        try {
            const res = await axios.get(url, { headers: signedHeaders, timeout: 10000 });
            return res.data?.state?.reported ?? null;
        } catch (err: any) {
            if (err.response?.status === 404) {
                return null;
            }
            if (err.response?.status === 403) {
                // Temporary AWS creds may have expired; clear so next call refreshes
                this.awsCreds = null;
            }
            console.warn(`X-Sense shadow fetch failed (${stationSn}/${page}):`, err.response?.status || err.message);
            return null;
        }
    }

    private parseDeviceShadow(
        device: XSenseDeviceRaw,
        shadowData: Record<string, any> | undefined,
        house: XSenseHouseRaw,
        station: XSenseStationRaw,
        roomMap: Record<string, string>
    ): XSenseSensor {
        const merged: Record<string, any> = {
            ...(device.status ?? {}),
            ...(shadowData ?? {}),
            ...(shadowData?.status ?? {}),
        };

        // X-Sense STH51 / STH0A / STH0B / STH0C encode readings under single-letter keys:
        // b = temperature, c = humidity, t = timestamp
        const temperature = toFiniteNumber(merged.temperature ?? merged.temp ?? merged.b);
        const humidity = toFiniteNumber(merged.humidity ?? merged.hum ?? merged.c);
        const batteryLevel = toFiniteNumber(merged.batInfo ?? merged.battery ?? merged.batteryLevel);
        const rfLevel = toFiniteNumber(merged.rfLevel);

        let online = station.onLine ?? true;
        if (shadowData && 'online' in shadowData) {
            online = String(shadowData.online) !== '0' && shadowData.online !== false;
        } else if (shadowData?.onlineTime) {
            online = true;
        }

        const rawTime = merged.time ?? merged.t;
        const lastUpdate = rawTime !== undefined && rawTime !== null ? String(rawTime) : undefined;

        return {
            id: device.deviceId,
            sn: device.deviceSn,
            name: device.deviceName,
            model: device.deviceType,
            houseId: house.houseId,
            houseName: house.houseName?.trim() || house.houseName,
            stationSn: station.stationSn,
            stationName: station.stationName?.trim() || station.stationName,
            roomId: device.roomId,
            roomName: device.roomId ? roomMap[device.roomId] : undefined,
            online,
            temperature,
            humidity,
            batteryLevel,
            batteryPercent: toBatteryPercent(batteryLevel),
            rfLevel,
            lastUpdate,
        };
    }

    public async fetchSensors(includeAll = false): Promise<XSenseStats> {
        await this.ensureAuthenticated();

        const houses = (await this.apiCall<XSenseHouseRaw[]>('102007', { utctimestamp: '0' })) ?? [];
        const sensors: XSenseSensor[] = [];

        for (const house of houses) {
            // Fetch rooms to resolve human-readable room names
            const roomMap: Record<string, string> = {};
            try {
                const roomsRes = await this.apiCall<any>('102008', {
                    houseId: house.houseId,
                    utctimestamp: '0',
                });
                const houseRooms = roomsRes?.houseRooms;
                if (Array.isArray(houseRooms)) {
                    for (const roomObj of houseRooms) {
                        if (roomObj?.roomId && roomObj?.roomName) {
                            roomMap[roomObj.roomId] = String(roomObj.roomName).trim();
                        }
                    }
                } else if (houseRooms && typeof houseRooms === 'object') {
                    for (const [roomId, roomObj] of Object.entries<any>(houseRooms)) {
                        if (roomObj?.roomName) {
                            roomMap[roomId] = String(roomObj.roomName).trim();
                        }
                    }
                }
            } catch (err) {
                console.warn(`X-Sense rooms fetch failed for house ${house.houseId}:`, (err as Error).message);
            }

            const stationRes = await this.apiCall<{ stations?: XSenseStationRaw[] }>('103007', {
                houseId: house.houseId,
                utctimestamp: '0',
            });

            for (const station of stationRes?.stations ?? []) {
                const devices = station.devices ?? [];
                if (devices.length === 0) continue;

                // Fetch station shadow containing all child device readings
                let reported: Record<string, any> | null = null;
                if (station.category !== 'SBS10') {
                    reported = await this.getThingShadow(house.mqttRegion, station.category, station.stationSn, '2nd_mainpage');
                }
                if (!reported) {
                    reported = await this.getThingShadow(house.mqttRegion, station.category, station.stationSn, 'mainpage');
                }

                const devsMap: Record<string, any> = reported?.devs ?? {};

                for (const device of devices) {
                    const shadowData = devsMap[device.deviceSn];
                    const sensor = this.parseDeviceShadow(device, shadowData, house, station, roomMap);
                    const isTempHumidity =
                        STH_MODELS.has(sensor.model) ||
                        sensor.temperature !== undefined ||
                        sensor.humidity !== undefined;

                    if (includeAll || isTempHumidity) {
                        sensors.push(sensor);
                    }
                }
            }
        }

        return {
            fetchedAt: new Date().toISOString(),
            sensors,
        };
    }
}
