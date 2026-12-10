// Who may do what on the workshop screens. The server is the real gate; this keeps the menu, the routes and
// the buttons honest so nobody is shown an action that will be refused.
//
// Matrix (a manager always has everything an attendant has):
//   attendant: operation (attendance, agenda, quotes, orders), WhatsApp QR and connection, customers and bikes,
//              parts, services and appointment types.
//   manager:   everything the attendant has + management (campaigns, insights, activity trail, company data and hours).
//   admin:     KodeX staff: everything inside the workshop + the KodeX area and the master panel.
//   mechanic / stock: the shop floor and the stock room, as before.
// 'admin' means KodeX staff only. The server already reports a non-KodeX admin as 'manager' (workshop owner),
// and roleOf() repeats that rule so a stale or hand-made user object can never gain KodeX powers here.
export const ROLE_LABELS={admin:'Administrador (equipe KodeX)',manager:'Gerente',attendant:'Atendente',mechanic:'Mecânico',stock:'Estoque'};

export const roleOf=user=>{
  if(!user||typeof user.role!=='string')return '';
  return user.role==='admin'&&user.kodex!==true?'manager':user.role;
};

const FRONT_DESK=['admin','manager','attendant'],MANAGEMENT=['admin','manager'],STOCK_ROOM=[...FRONT_DESK,'stock'];
const isKnown=user=>Object.hasOwn(ROLE_LABELS,roleOf(user));

const RULES={
  // Whoever answers the customers reads the QR code and reconnects WhatsApp.
  whatsappConnect:user=>FRONT_DESK.includes(roleOf(user)),
  // Unlinking the number is a KodeX-only operation.
  whatsappUnlink:user=>!!user&&user.kodex===true,
  // Every workshop profile sees the company data and hours; the owner (manager) and KodeX edit them.
  companyView:isKnown,
  companyEdit:user=>MANAGEMENT.includes(roleOf(user)),
  activityView:user=>MANAGEMENT.includes(roleOf(user)),
  // Services and appointment types: front desk, management and KodeX register and change; the shop floor only reads.
  serviceEdit:user=>FRONT_DESK.includes(roleOf(user)),
  // Customers and their bikes are registered at the front desk.
  customerEdit:user=>FRONT_DESK.includes(roleOf(user)),
  // Parts: the front desk, management, KodeX and the stock room register and change them.
  partEdit:user=>STOCK_ROOM.includes(roleOf(user)),
  kodexArea:user=>!!user&&user.kodex===true,
  frontDesk:user=>FRONT_DESK.includes(roleOf(user)),
  management:user=>MANAGEMENT.includes(roleOf(user))
};

export function can(user,action){
  return !!user&&typeof action==='string'&&Object.hasOwn(RULES,action)&&RULES[action](user)===true;
}

// Which screens offer which tools. `modules` is the list of plan modules sent by the server (state.modules) and
// `profile` is the tenant profile (settings.profile).

// The "Serviços" page (service orders + catalogue) needs the 'workshop' module and must not be hidden by the segment
// profile. This mirrors the menu rule in AppShell; a missing module list means "not restricted", as it does in the menu.
export const ordersPageAvailable=({modules,profile}={})=>(!Array.isArray(modules)||modules.includes('workshop'))&&profile?.navigation?.orders!==false;

// The service catalogue and the appointment types are what the Agenda books against, and the server accepts them
// whatever the plan. When the Serviços page is not available the front desk would have nowhere to register them, so
// the Company page offers the same catalogue in a "Serviços" tab. When the page exists it stays the only place:
// one screen per catalogue, so there is no second copy to keep in step.
export const catalogOnCompany=({user,modules,profile}={})=>can(user,'serviceEdit')&&!ordersPageAvailable({modules,profile});

// Data export (GET /api/export): managers and KodeX only, and only when the plan includes the 'export' module.
export const exportAvailable=({user,modules}={})=>can(user,'management')&&Array.isArray(modules)&&modules.includes('export');
