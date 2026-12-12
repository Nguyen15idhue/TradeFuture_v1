// Test isolation: never load .env.local (local relaxed/monitor overrides).
process.env.NODE_ENV = 'test';
