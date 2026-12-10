/**
 * The tests of the agent's budget rehearse on devnet: the build's default is mainnet,
 * and these tests sign with devnet's fixtures. Imported first, before the module that reads the switch.
 */
process.env.NEXT_PUBLIC_RYNTRA_CITY_MANDATE ??= "devnet";
