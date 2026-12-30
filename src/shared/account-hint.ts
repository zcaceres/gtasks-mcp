/** Points a `` `gtasks auth login` `` hint at a named Account when acting as one (D43). */
export const rewriteAccountLoginHint = (
  message: string,
  account: string | undefined,
  defaultAccount = 'default',
): string =>
  account !== undefined && account !== defaultAccount
    ? message.replaceAll('`gtasks auth login`', `\`gtasks auth login --account ${account}\``)
    : message;
