export interface BeemEnergyData {
    value: number;
    unit: string;
    quality: string;
}

export interface BeemStats {
    [key: string]: BeemEnergyData;
}

export interface BeemStatsResponse {
    [key: string]: BeemStats;
}

export interface BeemGlobalDeviceStats {
    last_production_value: number;
    today_production_value: number;
    month_production_value: number;
    year_production_value: number;
    total_production_value: number;
    power_unit: string;
    energy_unit: string;
}

export interface BeemDeviceYesterday {
    boxId: number;
    name: string;
    productionWh: number;
    productionKWh: number;
}

export interface BeemYesterdayStats {
    date: string;
    totalProductionWh: number;
    totalProductionKWh: number;
    devices: BeemDeviceYesterday[];
    intraday?: any;
}

export interface TeslaChargeState {
    battery_level: number;
    charging_state: string; // "Disconnected", "Charging", "Stopped", "Complete"
    charge_energy_added: number;
    charge_miles_added_rated: number;
    charge_rate: number; // Miles per hour
    charger_power: number; // kW
    charger_voltage: number;
    charger_actual_current: number;
    time_to_full_charge: number;
}

export interface TeslaStats {
    batteryLevel: number;
    chargingState: string;
    isCharging: boolean;
    chargerPowerkW: number;
    chargerWattage: number;
    chargeRateMiles: number;
    timeToFullCharge: number;
}

export interface PeugeotStats {
    batteryLevel: number;
    chargingState: string;
    isCharging: boolean;
    chargerWattage: number;
    chargingRateKmH?: number;
    remainingTimeMinutes?: number;
    plugged?: boolean;
    batteryAutonomyKm?: number;
}

export interface WallboxStats {
    status: number;
    chargingPower: number;
    addedRange: number;
    addedEnergy: number;
    [key: string]: any;
}

export interface EnedisStats {
    pdl: string;
    validAccess: boolean;
    consentExpirationDate?: string;
    yesterdayDate?: string;
    totalConsumptionWh?: number;
    totalConsumptionKWh?: number;
    totalProductionWh?: number;
    totalProductionKWh?: number;
    heuresCreusesWh?: number;
    heuresPleinesWh?: number;
    maxPowerVA?: number;
    maxPowerTime?: string;
    lastReading?: {
        date: string;
        valueWh: number;
    };
    error?: string;
}

export interface XSenseSensor {
    id: string;
    sn: string;
    name: string;
    model: string;
    houseId: string;
    houseName: string;
    stationSn: string;
    stationName: string;
    roomId?: string;
    roomName?: string;
    online: boolean;
    temperature?: number;
    humidity?: number;
    batteryLevel?: number;
    batteryPercent?: number;
    rfLevel?: number;
    lastUpdate?: string;
}

export interface XSenseStats {
    fetchedAt: string;
    sensors: XSenseSensor[];
    error?: string;
}

export interface TahomaTemperatureSensor {
    id: string;
    name: string;
    temperature: number;
    online: boolean;
    batteryLevel?: string;
}

export interface TahomaShutter {
    id: string;
    name: string;
    closure: number; // 0 = open, 100 = closed
    openClosed: 'open' | 'closed' | 'unknown';
    online: boolean;
}

export interface TahomaGarageDoor {
    id: string;
    name: string;
    openClosed: 'open' | 'closed' | 'unknown';
    online: boolean;
    partialAliasId?: string;
    isPartial?: boolean;
}

export interface TahomaStats {
    fetchedAt: string;
    temperatures: TahomaTemperatureSensor[];
    shutters: TahomaShutter[];
    garageDoors: TahomaGarageDoor[];
    error?: string;
}

export type TahomaCommandName = 'open' | 'close' | 'stop' | 'my' | 'partial' | 'setClosure';

export interface TahomaExecuteRequest {
    target?: 'upstairs' | 'all-shutters' | 'garage';
    deviceIds?: string[];
    command: TahomaCommandName;
    closure?: number;
}

export interface TahomaExecuteResponse {
    execId: string;
    label: string;
    command: TahomaCommandName;
    deviceCount: number;
    deviceNames: string[];
}

