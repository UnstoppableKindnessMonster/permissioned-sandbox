import { config } from 'dotenv'
config({ path: '.env.test', quiet: true })

process.env.SUPERUSER_DATABASE_URL ??= 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'
process.env.CORE_DATABASE_URL ??= 'postgresql://core_user:core_dev_pw@127.0.0.1:54322/postgres'
process.env.EXPERIMENT_DATABASE_URL ??= 'postgresql://experiment_user:experiment_dev_pw@127.0.0.1:54322/postgres'
