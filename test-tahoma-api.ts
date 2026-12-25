import { TahomaClient } from './tahoma';

async function main() {
    const email = process.env.SOMFY_EMAIL;
    const password = process.env.SOMFY_PASSWORD;

    if (!email || !password) {
        console.error('Usage: SOMFY_EMAIL="..." SOMFY_PASSWORD="..." npx ts-node test-tahoma-api.ts');
        process.exit(1);
    }

    console.log('Connecting to Somfy Overkiz Cloud (Europe)...');
    const client = new TahomaClient(email, password);
    const stats = await client.fetchStats();

    console.log(`\nFetched at: ${stats.fetchedAt}`);
    console.log(
        `Temperatures: ${stats.temperatures.length}, Shutters: ${stats.shutters.length}, Garage doors: ${stats.garageDoors.length}\n`
    );
    console.log(JSON.stringify(stats, null, 2));
}

main().catch((err) => {
    console.error('TaHoma test failed:', err.message || err);
    process.exit(1);
});
