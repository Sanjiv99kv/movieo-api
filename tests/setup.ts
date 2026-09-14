// Loaded before every suite. Keeps tests off the development database and
// silences the logger.
process.env.NODE_ENV = "test";
process.env.LOG_LEVEL = "silent";
process.env.DATABASE_URL ??= "postgres://movieo:movieo@localhost:5435/movieo_test";
process.env.REDIS_URL ??= "redis://localhost:6380";
