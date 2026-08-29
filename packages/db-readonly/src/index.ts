import { connect } from '@repo/db'

const url = process.env.EXPERIMENT_DATABASE_URL
if (!url) {
  throw new Error('EXPERIMENT_DATABASE_URL is not set.')
}

/** Connects as experiment_user: column-scoped SELECT on projects, nothing else.
 *  Writes attempted through this client are refused by Postgres, not by
 *  this module. There is no check here to bypass. */
export const readonlyDb = connect(url)
