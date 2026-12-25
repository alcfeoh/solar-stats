import { XSenseClient } from './xsense';

async function main() {
    const email = process.env.XSENSE_SECONDARY_EMAIL || process.env.XSENSE_EMAIL;
    const password = process.env.XSENSE_PASSWORD;
    const includeAll = process.argv.includes('--all');

    if (!email || !password) {
        console.error('Usage: XSENSE_EMAIL="..." XSENSE_PASSWORD="..." npx ts-node test-xsense-api.ts [--all]');
        console.error('Tip: Use a dedicated secondary X-Sense account with your home shared to it.');
        process.exit(1);
    }

    console.log(`Connecting to X-Sense Cloud as ${email}...`);
    const client = new XSenseClient(email, password);
    const stats = await client.fetchSensors(includeAll);

    console.log(`\nFetched at: ${stats.fetchedAt}`);
    console.log(`Sensors found: ${stats.sensors.length}\n`);
    console.log(JSON.stringify(stats, null, 2));
}

main().catch((err) => {
    console.error('X-Sense test failed:', err.message || err);
    process.exit(1);
});
