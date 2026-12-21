# Project

Project Description

<em>[TODO.md spec & Kanban Board](https://bit.ly/3fCwKfM)</em>

### Backlog

- [ ] Modify the card formatting so they aren't so long on creation for cards with long content  
- [ ] First data integration add google meet schedule (connectors write through FlowService with actor 'connector')  
- [ ] Add temporary edges  
- [ ] Add project rename/description edit in the designer (service `updateMeta` exists)  
- [ ] Add arrows to the edges to indicate the direction (Fix source/target drag snapping first: cards have a source and a target handle at the same spot on each side)  

### Todo

- [ ] Add project delete from the picker (today: "Remove from list" only)  
- [ ] Justify the text inside of a node  
- [ ] Allow markdown in the general content, images e.g. logos in the background  
- [ ] Increase the max height of a node  
- [ ] Add a modal confirmation before deleting or just allow it through the context panel  

### In Progress


### Done ✓

- [x] Labelled edges (edge label and type editor in the side panel)  
- [x] Reflect updated node content immediately (store reloads on change events)  
- [x] Allow changing the node type (edit modal)  
- [x] Investigate update node loop (replaced the urlLoadFlow effect with a store)  
- [x] Implement Undo/Redo feature (Ctrl+Z / Ctrl+Y, toolbar buttons)  
- [x] Add an activity record to facilitate undos  
- [x] Improve drag updating (one request per drag stop / resize end)  
- [x] Add ENV vars to disable dev features (dev tools only in unpackaged builds; FLOW_CONTROL_DATA_DIR)  

- [x] Improve the double target/source node snapping. Edges don't always start or snap  
- [x] Fix edges obscured under nodes for subnodes  
- [x] Fix drag and drop edge bug for sub nodes  
- [x] Add support for nested nodes  
- [x] Add a subtext indicating the type of node being edited. e.g. source, input, etc  
- [x] Unset SelectedNode/Edge when changing flows  
- [x] Ensure the slug doesn't show up and can't be edited in the Node edit form  
- [x] Update the name of the subflow when editing a subflow node (The flow name)  
- [x] Ensure the font size in the nodes is the same  
- [x] On edge delete unset slectedEdge state  
- [x] Start Architecting Rivver  
- [x] Investigate the refresh issue  
- [x] Builds overrite the files in the dist directory; modify so files are copied in  
- [x] Look into subflow creae bug  
- [x] Implement delete edge feature  

