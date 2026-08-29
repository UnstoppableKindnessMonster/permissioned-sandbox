import { connect } from '@repo/db'

const url = process.env.CORE_DATABASE_URL
if (!url) {
  throw new Error(
    'CORE_DATABASE_URL is not set. This package is for the high-trust core app only; ' +
    'the experiment app must use @repo/db-readonly.',
  )
}

/** Connects as core_user: full DML on projects. */
export const coreDb = connect(url)
