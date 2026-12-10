// Public snapshot of the SessionOpened and SessionSettled logs on Aevum.
// The matching ERC-20 transfer logs confirm the three amounts. This pin stays
// independent of both deployment configs so a redeploy cannot change the receipt.
export const FEATURED_SESSION = Object.freeze({
  chainId: 44005,
  meter: '0x371f76305A319a52792c2089C72A9ee6bfE9597d',
  sessionId: '0xa67cde26e329bffd29913bb77aeb03521289dc86033d0dab3b3ed1b90e3880c7',
  payer: '0xfeeE587CB443CB467545C76171c99d28851058Da',
  gatewayId: '0xc18d53904f6686bb9092ec1e5535fd925c15429fbe1eacc4766c00771087ee4f',
  gatewayName: 'Abuja-Edge-Node-01',
  recipient: '0xA9D9a3Ea396bC316F059DaDD82E9EdEF425429D9',
  status: 'settled',
  depositAmount: '500000',
  ratePerMinute: '100000',
  charged: '300000',
  refunded: '200000',
  secondsUsed: 180,
  openTx: '0x7f56857789224e591af3dc0c02a99923fbc8717f847f66911ea7a799cf0ac1cf',
  settleTx: '0xb0963ec7f3f7409b85886290be70736f08698b3c0148baa53c9290d5951842be',
});
