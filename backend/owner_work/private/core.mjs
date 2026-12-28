// One isolated review per role. All costs are reserved in USD cents.
export const roles={
  rici:{name:'Rici',title:'Executive coordinator',detail:'Turns a brief into a plan, identifies open questions and assigns the next steps.'},
  daniel:{name:'Daniel',title:'Marketing',detail:'Prepares campaign concepts, audience notes and copy. Cannot publish or buy ads.'},
  sales:{name:'Sales',title:'Sales agent',detail:'Drafts quotes and follow-ups from approved terms. Cannot contact leads.'},
  operations:{name:'Operations',title:'Operations agent',detail:'Organizes responsibilities, dependencies and a delivery checklist. Cannot change schedules.'},
  nova:{name:'Nova',title:'Quality supervisor',detail:'Checks the original brief and approved work for inconsistencies or unsupported claims.'}
};
export const ids=Object.keys(roles), price=4;
