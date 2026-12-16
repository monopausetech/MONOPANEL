// Navigation catalogues shared by the Classic and Meridian interfaces.

// cPanel-style tool groups (Classic home page, "All Tools", command palette)
export const USER_GROUPS = [
  { id: 'files', title: 'Files', colors: ['#2f80ed', '#1c9ad6', '#3c6fd8', '#14a39a', '#5b5fc7'], tools: [
    ['File Manager', 'folder-open', '#/files'], ['Disk Usage', 'hard-drive', '#/disk'], ['FTP Accounts', 'server', '#/ftp'],
    ['Backup', 'database-backup', '#/backups'], ['Git™ Version Control', 'git-branch', '#/git']] },
  { id: 'databases', title: 'Databases', colors: ['#f2994a', '#e07b24', '#d66b1e', '#c45c1a'], tools: [
    ['MySQL® Databases', 'database', '#/databases'], ['MySQL® Database Wizard', 'wand-sparkles', '#/db-wizard'],
    ['phpMyAdmin', 'table-2', '@phpmyadmin', true], ['Remote MySQL®', 'network', '#/remote-mysql']] },
  { id: 'domains', title: 'Domains', colors: ['#27ae60', '#1f9d55', '#2c9f6b', '#178a64'], tools: [
    ['Domains', 'globe', '#/domains'], ['Redirects', 'arrow-right-left', '#/redirects'], ['Zone Editor', 'list', '#/zone-editor'], ['Subdomains', 'git-fork', '#/domains?add=sub'], ['Aliases', 'link', '#/domains?add=alias'], ['Track DNS', 'scan-search', '#/track-dns']] },
  { id: 'email', title: 'Email', colors: ['#eb5757', '#d64545', '#e0663f', '#c9474f', '#b9415f'], tools: [
    ['Email Accounts', 'mail', '#/email-accounts'], ['Forwarders', 'forward', '#/forwarders'], ['Mailing Lists', 'mails', '#/lists'], ['Email Routing', 'route', '#/email-routing'], ['Autoresponders', 'message-square-reply', '#/autoresponders'],
    ['Default Address', 'inbox', '#/forwarders?catchall=1'], ['Email Filters', 'filter', '#/email-filters'], ['Spam Filters', 'shield-ban', '#/spam'], ['Track Delivery', 'mail-search', '#/track-delivery'], ['Email Deliverability', 'mail-check', '#/deliverability'],
    ['Address Importer', 'import', '#/address-importer'], ['Email Disk Usage', 'hard-drive', '#/email-disk'], ['Webmail', 'inbox', '@webmail', true]] },
  { id: 'metrics', title: 'Metrics', colors: ['#9b51e0', '#8a44d1', '#7b3fc4', '#6c3bb5'], tools: [
    ['Visitors', 'users', '#/visitors'], ['Errors', 'triangle-alert', '#/errors'], ['Bandwidth', 'chart-column', '#/bandwidth'], ['Raw Access', 'file-down', '#/raw-access'], ['Resource Usage', 'gauge', '#/resources']] },
  { id: 'security', title: 'Security', colors: ['#2d9cdb', '#2386c0', '#1f77ab', '#1b6a99', '#175b85'], tools: [
    ['SSL/TLS Status', 'shield-check', '#/ssl'], ['SSH Access', 'key-round', '#/ssh'], ['IP Blocker', 'ban', '#/ipblocker'],
    ['Directory Privacy', 'lock', '#/privacy'], ['Hotlink Protection', 'link-2-off', '#/hotlink'], ['Two-Factor Authentication', 'fingerprint', '#/2fa'], ['Manage API Tokens', 'key-square', '#/tokens']] },
  { id: 'software', title: 'Software', colors: ['#0f9d8a', '#13897a', '#2b8a6e', '#3b7f5f', '#4a7451', '#16766b'], tools: [
    ['MultiPHP Manager', 'layers', '#/multiphp'], ['MultiPHP INI Editor', 'sliders-horizontal', '#/phpini'], ['Setup Node.js App', 'hexagon', '#/apps/node'],
    ['Setup Python App', 'code', '#/apps/python'], ['Laravel Manager', 'flame', '#/laravel'], ['WordPress Installer', 'rocket', '#/wordpress']] },
  { id: 'vps', title: 'VPS Servers', colors: ['#334e8c', '#28407a'], tools: [['VPS Manager', 'boxes', '#/vps'], ['Create a VPS', 'circle-plus', '#/vps?create=1']] },
  { id: 'advanced', title: 'Advanced', colors: ['#4f5d75', '#5b6b84', '#475569', '#3f4b5e'], tools: [
    ['Terminal', 'terminal', '#/terminal'], ['Cron Jobs', 'calendar-clock', '#/cron'], ['Indexes', 'list-tree', '#/indexes'], ['Error Pages', 'file-warning', '#/error-pages'], ['Process Manager', 'cpu', '#/processes'], ['Jobs & Logs', 'list-checks', '#/jobs']] },
  { id: 'prefs', title: 'Preferences', colors: ['#6b7280', '#64748b'], tools: [['Account Preferences', 'settings-2', '#/preferences'], ['Password & Security', 'lock-keyhole', '#/password'], ['Contact Information', 'at-sign', '#/contact']] },
];

// Which package feature (WHM → Feature Manager) each tool depends on.
export const TOOL_FEATURE = {
  '#/files': 'filemanager', '#/ftp': 'ftp', '#/backups': 'backups', '#/git': 'git', '#/databases': 'databases', '#/db-wizard': 'databases', '@phpmyadmin': 'phpmyadmin', '#/remote-mysql': 'databases',
  '#/zone-editor': 'dns', '#/email-accounts': 'email', '#/forwarders': 'email', '#/lists': 'email', '#/email-routing': 'email', '#/autoresponders': 'email', '#/forwarders?catchall=1': 'email', '#/email-filters': 'email',
  '#/spam': 'email', '#/track-delivery': 'email', '#/deliverability': 'email', '#/address-importer': 'email', '#/email-disk': 'email', '@webmail': 'email', '#/visitors': 'metrics', '#/errors': 'metrics',
  '#/bandwidth': 'metrics', '#/raw-access': 'metrics', '#/ssl': 'ssl', '#/ssh': 'ssh', '#/tokens': 'api', '#/apps/node': 'apps', '#/apps/python': 'apps', '#/wordpress': 'wordpress', '#/vps': 'vps', '#/vps?create=1': 'vps',
  '#/terminal': 'terminal', '#/cron': 'cron', '#/email': 'email', '#/lists': 'email', '#/file-manager': 'filemanager', '#/tokens': 'api',
};

// Meridian sidebar (goal-based hubs)
export const MER_USER_NAV = [
  [null, [['Dashboard', 'layout-dashboard', '#/']]],
  ['Manage', [['Websites & Apps', 'globe', '#/websites'], ['Email', 'mail', '#/email'], ['Files', 'folder', '#/files'], ['Databases', 'database', '#/databases']]],
  ['Protect', [['Security', 'shield', '#/security']]],
  ['Monitor', [['Performance', 'fast-forward', '#/performance']]],
  ['Develop', [['Terminal', 'square-terminal', '#/terminal'], ['VPS Servers', 'boxes', '#/vps'], ['Cron Jobs', 'calendar-clock', '#/cron'], ['All Tools', 'layout-grid', '#/tools']]],
];
// Classic tool routes highlight the hub they belong to.
export const HUB_OF = {
  '/domains': '/websites', '/redirects': '/websites', '/zone-editor': '/websites', '/multiphp': '/websites', '/phpini': '/websites', '/apps': '/websites', '/laravel': '/websites', '/wordpress': '/websites',
  '/error-pages': '/websites', '/indexes': '/websites', '/track-dns': '/websites', '/forwarders': '/email', '/lists': '/email', '/email-routing': '/email', '/autoresponders': '/email', '/email-filters': '/email',
  '/spam': '/email', '/track-delivery': '/email', '/deliverability': '/email', '/email-accounts': '/email', '/address-importer': '/email', '/email-disk': '/email', '/disk': '/files', '/ftp': '/files',
  '/backups': '/files', '/git': '/files', '/db-wizard': '/databases', '/remote-mysql': '/databases', '/ssl': '/security', '/ssh': '/security', '/ipblocker': '/security', '/privacy': '/security',
  '/hotlink': '/security', '/2fa': '/security', '/password': '/security', '/tokens': '/security', '/visitors': '/performance', '/errors': '/performance', '/bandwidth': '/performance',
  '/raw-access': '/performance', '/resources': '/performance', '/processes': '/performance', '/jobs': '/tools', '/contact': '/tools', '/preferences': '/tools',
};

// Command palette quick actions (account side)
export const USER_ACTIONS = [
  ['Add Website', 'circle-plus', '#/websites?add=1', 'websites domain site new'],
  ['Install WordPress', 'rocket', '#/websites?add=1&build=wordpress', 'wordpress wp blog cms', 'wordpress'],
  ['Deploy a Node.js App', 'hexagon', '#/websites?add=1&build=node', 'node nodejs app express next git', 'apps'],
  ['Deploy from a Git Repository', 'git-branch', '#/websites?add=1&build=git', 'git github deploy laravel php repo', 'git'],
  ['Create Email Account', 'mail-plus', '#/email?new=1', 'email mailbox inbox new', 'email'],
  ['Create Forwarder', 'forward', '#/email?tab=forwarders&new=1', 'forward redirect email alias', 'email'],
  ['Create Mailing List', 'mails', '#/email?tab=lists&new=1', 'list distribution group newsletter', 'email'],
  ['Create Database', 'database-zap', '#/databases?new=1', 'mysql mariadb database new', 'databases'],
  ['Open phpMyAdmin', 'table-2', '@phpmyadmin', 'phpmyadmin sql query', 'phpmyadmin'],
  ['Create Backup', 'archive', '#/files?tab=backups&run=1', 'backup download restore archive', 'backups'],
  ['Upload Files', 'file-up', '#/files', 'upload file manager ftp', 'filemanager'],
  ['Create FTP Account', 'server', '#/files?tab=ftp', 'ftp sftp file transfer', 'ftp'],
  ['Run AutoSSL', 'shield-check', '#/security?autossl=1', 'ssl https certificate lets encrypt autossl', 'ssl'],
  ['Block an IP Address', 'ban', '#/security?tab=protection', 'block ip deny firewall'],
  ['Add DNS Record', 'list-plus', '#/zone-editor', 'dns record a cname mx txt zone', 'dns'],
  ['Change PHP Version', 'layers', '#/multiphp', 'php version multiphp'],
  ['Add Cron Job', 'calendar-clock', '#/cron', 'cron schedule task', 'cron'],
  ['Open Terminal', 'square-terminal', '#/terminal', 'terminal shell ssh console', 'terminal'],
  ['Create a VPS', 'boxes', '#/vps?create=1', 'vps server container incus', 'vps'],
  ['Generate API Token', 'key-square', '#/security?tab=advanced', 'api token key automation', 'api'],
  ['Open Webmail', 'inbox', '@webmail', 'webmail roundcube read mail', 'email'],
];

export const ADMIN_NAV = [
  ['Server', [['Dashboard', 'gauge', '#/'], ['Service Manager', 'server-cog', '#/services'], ['PHP Versions & Extensions', 'layers', '#/php'], ['Process Manager', 'cpu', '#/processes'], ['Disk Usage', 'hard-drive', '#/diskusage'], ['Terminal', 'terminal', '#/terminal'], ['File Manager', 'folder-tree', '#/files'], ['Power Options', 'power', '#/power']]],
  ['Accounts', [['List Accounts', 'users', '#/accounts'], ['Create Account', 'user-plus', '#/accounts/new'], ['Packages', 'package', '#/packages'], ['Feature Manager', 'toggle-right', '#/features'], ['Resellers', 'briefcase', '#/resellers'], ['cPanel Transfer', 'cloud-download', '#/transfer']]],
  ['VPS', [['VPS Servers', 'boxes', '#/vps']]],
  ['DNS', [['DNS Zones', 'list', '#/dns']]],
  ['Email', [['Mail Queue', 'mails', '#/mailqueue']]],
  ['SQL', [['MySQL Processes', 'database-zap', '#/mysql']]],
  ['Security', [['Firewall', 'shield', '#/firewall'], ['Brute Force Protection', 'shield-alert', '#/bruteforce'], ['API Tokens', 'key', '#/tokens'], ['Administrators', 'user-cog', '#/admins'], ['Activity Log', 'history', '#/audit']]],
  ['Backup', [['Backups', 'database-backup', '#/backups']]],
  ['Panel', [['Server Settings', 'settings', '#/settings'], ['Updates', 'refresh-cw', '#/updates'], ['Jobs', 'list-checks', '#/jobs'], ['Password & 2FA', 'lock-keyhole', '#/password']]],
];
export const ADMIN_ACTIONS = [
  ['Create Account', 'user-plus', '#/accounts/new', 'new account cpanel user hosting'],
  ['Create Package', 'package', '#/packages?new=1', 'package plan limits'],
  ['Transfer from cPanel', 'cloud-download', '#/transfer', 'import migrate cpanel whm transfer'],
  ['Restart a Service', 'server-cog', '#/services', 'restart nginx mysql postfix service'],
  ['Install a PHP Extension', 'layers', '#/php', 'php extension gmp imagick redis ioncube version install multiphp easyapache'],
  ['View Mail Queue', 'mails', '#/mailqueue', 'mail queue postfix stuck email'],
  ['Unban an IP', 'shield-alert', '#/bruteforce', 'fail2ban unban blocked brute force'],
  ['Open Root Terminal', 'terminal', '#/terminal', 'terminal root shell ssh'],
  ['Check for Updates', 'refresh-cw', '#/updates', 'update upgrade github'],
  ['Run All Backups', 'database-backup', '#/backups', 'backup all accounts'],
];
export const RESELLER_NAV = [
  ['Reseller', [['Dashboard', 'gauge', '#/'], ['List Accounts', 'users', '#/accounts'], ['Create Account', 'user-plus', '#/accounts/new'], ['Jobs', 'list-checks', '#/jobs'], ['Password & 2FA', 'lock-keyhole', '#/password']]],
];
