// fw3-shaped IPv4 INPUT layout (as on Spark): device-bound GL.iNet rules, the ESTABLISHED accept,
// WAN dispatch, and the zone chain where a src=wan rule lands.
export function fw3Rules({ drops = true, shadow = null, extraWan = [] } = {}) {
  return ['-P INPUT ACCEPT', '-N input_rule', '-N input_wan_rule', '-N syn_flood', '-N zone_wan_input',
    '-A INPUT -i br-lan -p icmp -m icmp --icmp-type 8 -j DROP',
    '-A INPUT ! -s 192.168.8.0/24 -i br-lan -m comment --comment Block-INPUT-IP -j DROP',
    '-A INPUT -i lo -m comment --comment "!fw3" -j ACCEPT',
    '-A INPUT -m comment --comment "!fw3: Custom input rule chain" -j input_rule',
    '-A INPUT -m conntrack --ctstate RELATED,ESTABLISHED -m comment --comment "!fw3" -j ACCEPT',
    '-A INPUT -p tcp -m tcp --tcp-flags FIN,SYN,RST,ACK SYN -m comment --comment "!fw3" -j syn_flood',
    ...(shadow ? [shadow] : []),
    '-A INPUT -i eth0 -m comment --comment "!fw3" -j zone_wan_input',
    '-A INPUT -i rmnet_mhi0 -m comment --comment "!fw3" -j zone_wan_input',
    '-A syn_flood -p tcp -m tcp --tcp-flags FIN,SYN,RST,ACK SYN -m limit --limit 25/sec --limit-burst 50 -j RETURN',
    '-A syn_flood -j DROP',
    '-A zone_wan_input -m comment --comment "!fw3: Custom wan input rule chain" -j input_wan_rule',
    ...extraWan,
    ...(drops ? ['tcp', 'udp'].map(p => `-A zone_wan_input -p ${p} -m set --match-set netinv_blocklist src -m comment --comment "!fw3: netinv: threat blocklist" -j DROP`) : []),
    '-A zone_wan_input -p udp -m udp --dport 68 -m comment --comment "!fw3: Allow-DHCP-Renew" -j ACCEPT',
    '-A zone_wan_input -m comment --comment "!fw3" -j zone_wan_src_REJECT'].join('\n');
}
