const { createApp, ref, computed, onMounted, watch } = Vue;

// ⚠️ Make sure to paste your actual SUPABASE_ANON_KEY here!
const SUPABASE_URL = 'https://gmcxvsxvhkbuahpjgvar.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImdtY3h2c3h2aGtidWFocGpndmFyIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODU1MDMyMDgsImV4cCI6MjEwMTA3OTIwOH0.oq-nCOsPXljhF6CgC20E1AN6Tfyeqk-wVgSltfRHuAg'; 
const supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

createApp({
    setup() {
        // --- 1. CORE STATE ---
        const isLoggedIn = ref(false);
        const currentUser = ref(null);
        const loginUsername = ref('');
        const loginPassword = ref('');
        const loginError = ref('');

        const currentView = ref('operations');
        const currentTime = ref('');
        const activeGroups = ref([]);
        const currentDayName = ref('');
        const isLoading = ref(true);

        const employees = ref([]);
        const performanceData = ref([]);
        const daysOfWeek = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
        const presentSortBy = ref('name');

        // --- 2. NIGHT SHIFT TIME LOGIC (9PM to 6AM Shift) ---
        const performanceCategories = ['Patch Panel', 'Patch Panel (E2E)', 'Arm Kata', 'Shrinking Hole'];
        const currentPerformanceCategory = ref('Patch Panel');
        const showPerfMenu = ref(false);

        const getShiftLogicalDate = () => {
            const now = new Date();
            if (now.getHours() < 7) { now.setDate(now.getDate() - 1); }
            return now;
        };

        const getShiftDate = () => {
            const now = getShiftLogicalDate();
            const year = now.getFullYear();
            const month = String(now.getMonth() + 1).padStart(2, '0');
            const day = String(now.getDate()).padStart(2, '0');
            return `${year}-${month}-${day}`;
        };
        const viewShiftDate = ref(getShiftDate());

        const getShiftDayName = () => {
            return daysOfWeek[getShiftLogicalDate().getDay()];
        };

        // --- 3. MULTIPLAYER TASKS (SYNCED WITH SUPABASE) ---
        const tasks = ref({});
        const selectedTaskKeys = ref([]);
        const idleTaskKeys = computed(() => Object.keys(tasks.value).filter(k => tasks.value[k].status === 'idle'));
        const isAllSelected = computed(() => idleTaskKeys.value.length > 0 && selectedTaskKeys.value.length === idleTaskKeys.value.length);

        // Fetch live tasks from Supabase and map them to our UI
        const fetchTasks = async () => {
            try {
                const { data, error } = await supabaseClient.from('active_tasks').select('*');
                if (error) throw error;
                
                const newTasks = {};
                data.forEach(dbTask => {
                    const existingTask = tasks.value[dbTask.task_key];
                    
                    newTasks[dbTask.task_key] = {
                        name: dbTask.name,
                        duration: dbTask.duration,
                        status: dbTask.status,
                        startTime: dbTask.start_time,
                        elapsed: dbTask.elapsed || 0,
                        workers: dbTask.workers || [],
                        operatorLogs: dbTask.operator_logs || [],
                        // Preserve the local interval so the timer doesn't stutter on refresh
                        timerInterval: existingTask ? existingTask.timerInterval : null
                    };

                    // If it's started but has no timer running (e.g. freshly loaded on a wingman's phone), start it locally
                    if (dbTask.status === 'started' && !newTasks[dbTask.task_key].timerInterval) {
                        newTasks[dbTask.task_key].timerInterval = setInterval(() => {
                            if (tasks.value[dbTask.task_key]) {
                                tasks.value[dbTask.task_key].elapsed++;
                            }
                        }, 1000);
                    }
                });
                
                // Stop timers for tasks that were deleted by someone else
                Object.keys(tasks.value).forEach(k => {
                    if (!newTasks[k] && tasks.value[k].timerInterval) {
                        clearInterval(tasks.value[k].timerInterval);
                    }
                });

                tasks.value = newTasks;
            } catch (err) { console.error("Error fetching tasks:", err); }
        };

        // Bulk save updates back to Supabase (WITH STRICT ERROR ALERTS)
        const saveTasksState = async () => {
            const updates = Object.keys(tasks.value).map(k => {
                const t = tasks.value[k];
                return {
                    task_key: k,
                    name: t.name,
                    duration: t.duration,
                    status: t.status,
                    start_time: t.startTime,
                    elapsed: t.elapsed, 
                    workers: t.workers,
                    operator_logs: t.operatorLogs
                };
            });
            
            if (updates.length > 0) {
                const { error } = await supabaseClient.from('active_tasks').upsert(updates, { onConflict: 'task_key' });
                if (error) {
                    console.error("Supabase Save Error:", error);
                    alert("CRITICAL ERROR: Failed to sync with database!\nReason: " + error.message);
                }
            }
        };

        // Add task with strict fallback if DB rejects
        const addNewTask = async () => {
            const newKey = 'task_' + Date.now();
            const newTask = { task_key: newKey, name: "", duration: "15 mins", status: 'idle', start_time: null, elapsed: 0, workers: [], operator_logs: [] };
            
            // Instantly show on UI for responsiveness
            tasks.value[newKey] = { name: "", duration: "15 mins", status: 'idle', startTime: null, elapsed: 0, workers: [], operatorLogs: [], timerInterval: null };
            
            // Save to DB and strictly check for errors
            const { error } = await supabaseClient.from('active_tasks').insert([newTask]);
            
            if (error) {
                console.error("Supabase Add Task Error:", error);
                alert("DATABASE BLOCK: Could not create task in Supabase.\nReason: " + error.message);
                // Remove it from the screen since the database rejected it
                delete tasks.value[newKey];
            }
        };

        const removeTask = async (key) => {
            if (confirm("Are you sure you want to delete this task block?")) {
                if(tasks.value[key]?.timerInterval) clearInterval(tasks.value[key].timerInterval);
                delete tasks.value[key];
                selectedTaskKeys.value = selectedTaskKeys.value.filter(k => k !== key);
                
                const { error } = await supabaseClient.from('active_tasks').delete().eq('task_key', key);
                if (error) alert("Failed to delete from database: " + error.message);
            }
        };

        const toggleSelectAll = () => { selectedTaskKeys.value = isAllSelected.value ? [] : [...idleTaskKeys.value]; };
        
        const deleteSelectedTasks = async () => {
            if (confirm(`Are you sure you want to delete ${selectedTaskKeys.value.length} selected task(s)?`)) {
                const keysToDelete = [...selectedTaskKeys.value];
                keysToDelete.forEach(key => {
                    if(tasks.value[key]?.timerInterval) clearInterval(tasks.value[key].timerInterval);
                    delete tasks.value[key];
                });
                selectedTaskKeys.value = [];
                const { error } = await supabaseClient.from('active_tasks').delete().in('task_key', keysToDelete);
                if (error) alert("Failed to delete from database: " + error.message);
            }
        };

        // --- 4. AUTH & USERS ---
        const isAdmin = computed(() => currentUser.value && (currentUser.value.role || '').toLowerCase() === 'admin');
        const isPOC = computed(() => currentUser.value && ['admin', 'poc'].includes((currentUser.value.role || '').toLowerCase()));
        
        const canOperateTask = (task) => {
            if (!currentUser.value) return false;
            if (isPOC.value && (currentUser.value.role || '').toLowerCase() === 'admin') return true; 
            const wingman = task.workers.find(w => w.role === 'Wingman');
            return wingman && wingman.name === currentUser.value.name;
        };

        try {
            const savedSession = localStorage.getItem('shiftManagerUser');
            if (savedSession) {
                currentUser.value = JSON.parse(savedSession);
                isLoggedIn.value = true;
                currentView.value = (currentUser.value.role || '').toLowerCase() === 'admin' ? 'manage_users' : 'operations';
            }
        } catch (e) { localStorage.removeItem('shiftManagerUser'); }

        const fetchData = async() => {
            try {
                const { data: empData, error: empError } = await supabaseClient.from('employees').select('*');
                if (empError) throw empError;
                
                const savedBreaks = JSON.parse(localStorage.getItem('shiftManagerBreaks') || '{}');

                employees.value = empData.map(emp => {
                    const saved = savedBreaks[emp.id] || {};
                    return {
                        ...emp,
                        isOnBreak: saved.isOnBreak || false,
                        breakLabel: saved.breakLabel || '',
                        breakEndTime: saved.breakEndTime || null,
                        breakTimeLeft: '',
                        breakNotified: saved.breakNotified || false, 
                        last12BreakDate: saved.last12BreakDate || null,
                        last1BreakDate: saved.last1BreakDate || null
                    };
                });

                const { data: perfData, error: perfError } = await supabaseClient.from('performance').select('*');
                if (perfError) throw perfError;
                performanceData.value = perfData;

                initializeDailyAttendance();
                isLoading.value = false;
            } catch (error) { console.error(error.message); isLoading.value = false; }
        };

        const initializeDailyAttendance = () => {
            currentDayName.value = getShiftDayName(); 
            
            employees.value.forEach(emp => {
                if ((emp.role || '').toLowerCase() === 'admin') {
                    emp.currentStatus = 'System Admin';
                    return;
                }
                
                if (emp.schedule && emp.schedule[currentDayName.value]) {
                    emp.currentStatus = emp.schedule[currentDayName.value] === 'Work' ? 'Present' : 'Rest Day';
                }
            });
        };

        const handleLogin = () => {
            const inputUser = (loginUsername.value || '').toString().trim().toLowerCase();
            const inputPass = (loginPassword.value || '').toString().trim();
            const user = employees.value.find(e => (e.username || '').toString().trim().toLowerCase() === inputUser && (e.password || '').toString().trim() === inputPass);

            if (user) {
                currentUser.value = user; isLoggedIn.value = true; loginError.value = '';
                localStorage.setItem('shiftManagerUser', JSON.stringify(user)); 
                currentView.value = (user.role || '').toLowerCase() === 'admin' ? 'manage_users' : 'operations';
            } else { loginError.value = 'Invalid Username or Password.'; }
        };

        const handleLogout = () => {
            localStorage.removeItem('shiftManagerUser');
            isLoggedIn.value = false; currentUser.value = null; loginUsername.value = ''; loginPassword.value = ''; currentView.value = 'operations';
        };

        // --- 5. BREAK MANAGER LOGIC ---
        
        const deployed12BreakGroup = ref(localStorage.getItem('deployed12BreakGroup') || null);
        const deployed1BreakGroup = ref(localStorage.getItem('deployed1BreakGroup') || null);

        const group12BreakState = ref(JSON.parse(localStorage.getItem('group12BreakState') || '{"date": "", "started": false, "ended": false}'));
        const group1BreakState = ref(JSON.parse(localStorage.getItem('group1BreakState') || '{"date": "", "started": false, "ended": false}'));
        
        const saveGroupBreakState = () => {
            localStorage.setItem('group12BreakState', JSON.stringify(group12BreakState.value));
            localStorage.setItem('group1BreakState', JSON.stringify(group1BreakState.value));
        };

        const saveBreaksState = () => {
            const breakStates = {};
            employees.value.forEach(emp => {
                if (emp.isOnBreak || emp.last12BreakDate || emp.last1BreakDate) {
                    breakStates[emp.id] = {
                        isOnBreak: emp.isOnBreak,
                        breakLabel: emp.breakLabel,
                        breakEndTime: emp.breakEndTime,
                        breakNotified: emp.breakNotified,
                        last12BreakDate: emp.last12BreakDate,
                        last1BreakDate: emp.last1BreakDate
                    };
                }
            });
            localStorage.setItem('shiftManagerBreaks', JSON.stringify(breakStates));
        };

        const startBreak = (emp, minutes, label) => {
            if (emp.busy) { alert(`${emp.name} is currently deployed on a task!`); return; }
            emp.isOnBreak = true;
            emp.breakLabel = label;
            emp.breakEndTime = Date.now() + (minutes * 60000);
            emp.breakTimeLeft = `${minutes.toString().padStart(2, '0')}:00`;
            emp.breakNotified = false; 
            emp.currentStatus = 'Present';
            saveBreaksState(); 
        };

        const endBreak = (emp) => {
            emp.isOnBreak = false; 
            emp.breakLabel = ''; 
            emp.breakEndTime = null; 
            emp.breakTimeLeft = ''; 
            emp.breakNotified = false;
            saveBreaksState(); 
        };

        const checkBreaks = () => {
            const now = new Date();
            const nowMs = now.getTime();
            const hours = now.getHours();
            const mins = now.getMinutes();
            const shiftDate = getShiftDate();
            let stateChanged = false;

            if (group12BreakState.value.date !== shiftDate) {
                group12BreakState.value = { date: shiftDate, started: false, ended: false };
                saveGroupBreakState();
            }
            if (group1BreakState.value.date !== shiftDate) {
                group1BreakState.value = { date: shiftDate, started: false, ended: false };
                saveGroupBreakState();
            }

            if (hours === 0 && deployed12BreakGroup.value) {
                employees.value.forEach(emp => {
                    if (emp.currentStatus === 'Present' && emp.group === deployed12BreakGroup.value && emp.last12BreakDate !== shiftDate && !emp.isOnBreak) {
                        emp.isOnBreak = true;
                        emp.breakLabel = '12:00 AM Break';
                        emp.breakEndTime = nowMs + ((60 - mins) * 60000); 
                        emp.breakTimeLeft = `${(60 - mins).toString().padStart(2, '0')}:00`;
                        emp.breakNotified = true; 
                        emp.last12BreakDate = shiftDate; 
                        stateChanged = true;
                    }
                });
                
                if (!group12BreakState.value.started) {
                    group12BreakState.value.started = true;
                    saveGroupBreakState();
                    alert(`🚨 BREAK STARTED: Group ${deployed12BreakGroup.value} is now on their 12:00 AM break!`);
                }
            }

            if (hours >= 1 && deployed12BreakGroup.value && group12BreakState.value.started && !group12BreakState.value.ended) {
                group12BreakState.value.ended = true;
                saveGroupBreakState();
                alert(`✅ BREAK ENDED: Group ${deployed12BreakGroup.value}'s 12:00 AM break is done. They are now available!`);
            }

            if (hours === 1 && deployed1BreakGroup.value) {
                employees.value.forEach(emp => {
                    if (emp.currentStatus === 'Present' && emp.group === deployed1BreakGroup.value && emp.last1BreakDate !== shiftDate && !emp.isOnBreak) {
                        emp.isOnBreak = true;
                        emp.breakLabel = '1:00 AM Break';
                        emp.breakEndTime = nowMs + ((60 - mins) * 60000);
                        emp.breakTimeLeft = `${(60 - mins).toString().padStart(2, '0')}:00`;
                        emp.breakNotified = true; 
                        emp.last1BreakDate = shiftDate;
                        stateChanged = true;
                    }
                });

                if (!group1BreakState.value.started) {
                    group1BreakState.value.started = true;
                    saveGroupBreakState();
                    alert(`🚨 BREAK STARTED: Group ${deployed1BreakGroup.value} is now on their 1:00 AM break!`);
                }
            }

            if (hours >= 2 && deployed1BreakGroup.value && group1BreakState.value.started && !group1BreakState.value.ended) {
                group1BreakState.value.ended = true;
                saveGroupBreakState();
                alert(`✅ BREAK ENDED: Group ${deployed1BreakGroup.value}'s 1:00 AM break is done. They are now available!`);
            }

            employees.value.forEach(emp => {
                if (emp.isOnBreak && emp.breakEndTime) {
                    const diff = emp.breakEndTime - nowMs;
                    if (diff <= 0) {
                        if (!emp.breakNotified) {
                            alert(`⏰ REMINDER: ${emp.name}'s break (${emp.breakLabel}) is over! They are now available.`);
                        }
                        endBreak(emp); 
                        stateChanged = true;
                    } else {
                        const m = Math.floor(diff / 60000).toString().padStart(2, '0');
                        const s = Math.floor((diff % 60000) / 1000).toString().padStart(2, '0');
                        emp.breakTimeLeft = `${m}:${s}`;
                    }
                }
            });

            if (stateChanged) saveBreaksState(); 
        };

        // --- 6. MANAGE USERS DASHBOARD ---
        const manageSortBy = ref('name');
        const manageSortDesc = ref(false);
        const showAddUserModal = ref(false);
        const newUser = ref({ name: '', group: 'A1', role: 'Operator', email: '', username: '', password: '' });

        const toggleManageSort = (column) => {
            if (manageSortBy.value === column) { manageSortDesc.value = !manageSortDesc.value; } 
            else { manageSortBy.value = column; manageSortDesc.value = false; }
        };

        const sortedManageEmployees = computed(() => {
            let list = [...employees.value];
            list.sort((a, b) => {
                let valA = (a[manageSortBy.value] || '').toString().toLowerCase();
                let valB = (b[manageSortBy.value] || '').toString().toLowerCase();
                if (valA < valB) return manageSortDesc.value ? 1 : -1;
                if (valA > valB) return manageSortDesc.value ? -1 : 1;
                return 0;
            });
            return list;
        });

        const saveCredentials = async(emp) => {
            try {
                const { data, error } = await supabaseClient.from('employees').update({ 
                    name: emp.name, group: emp.group, role: emp.role, email: emp.email, username: emp.username, password: emp.password 
                })
                .eq('id', emp.id)
                .select(); 
                
                if (error) throw error; 
                if (!data || data.length === 0) throw new Error("Update blocked by database (Check RLS) or ID not found.");

                alert(`✅ Saved profile for ${emp.name}`);
            } catch (error) { 
                alert('Failed to save to Supabase: ' + error.message); 
                fetchData(); 
            }
        };

        const submitNewUser = async () => {
            if (!newUser.value.name || !newUser.value.username || !newUser.value.password) { alert('Name, Username, and Password are required!'); return; }
            const defaultSchedule = { Mon: 'Work', Tue: 'Work', Wed: 'Work', Thu: 'Work', Fri: 'Work', Sat: 'Rest', Sun: 'Rest' };
            try {
                const { error } = await supabaseClient.from('employees').insert([{
                    name: newUser.value.name, group: newUser.value.group, role: newUser.value.role, email: newUser.value.email, username: newUser.value.username, password: newUser.value.password, schedule: defaultSchedule
                }]);
                if (error) throw error;
                alert('✅ User created successfully!');
                showAddUserModal.value = false;
                newUser.value = { name: '', group: 'A1', role: 'Operator', email: '', username: '', password: '' };
                fetchData(); 
            } catch (err) { alert('Failed to create user: ' + err.message); }
        };

        const deleteUser = async (id, name) => {
            if (!confirm(`WARNING: Are you sure you want to permanently delete ${name}?`)) return;
            try {
                const { error } = await supabaseClient.from('employees').delete().eq('id', id);
                if (error) throw error;
                fetchData();
            } catch (err) { alert('Failed to delete user: ' + err.message); }
        };

        // --- 7. SCHEDULE DASHBOARD ---
        const scheduleSortBy = ref('name');
        const scheduleSortDesc = ref(false);
        
        const breakSlot12 = ref(localStorage.getItem('breakSlot12') || 'A1');
        const breakSlot1 = ref(localStorage.getItem('breakSlot1') || 'A2');

        watch(breakSlot12, (val) => localStorage.setItem('breakSlot12', val));
        watch(breakSlot1, (val) => localStorage.setItem('breakSlot1', val));

        const toggleScheduleSort = (column) => {
            if (scheduleSortBy.value === column) { scheduleSortDesc.value = !scheduleSortDesc.value; } 
            else { scheduleSortBy.value = column; scheduleSortDesc.value = false; }
        };

        const sortedScheduleEmployees = computed(() => {
            let list = employees.value.filter(emp => (emp.role || '').toLowerCase() !== 'admin');
            list.sort((a, b) => {
                let valA = (a[scheduleSortBy.value] || '').toString().toLowerCase();
                let valB = (b[scheduleSortBy.value] || '').toString().toLowerCase();
                if (valA < valB) return scheduleSortDesc.value ? 1 : -1;
                if (valA > valB) return scheduleSortDesc.value ? -1 : 1;
                return 0;
            });
            return list;
        });

        const updateRole = async (emp) => {
            try {
                const { data, error } = await supabaseClient.from('employees')
                    .update({ role: emp.role })
                    .eq('id', emp.id)
                    .select(); 
        
                if (error) throw error;
                if (!data || data.length === 0) {
                    throw new Error("Update blocked by database (Check Supabase RLS policies) or ID not found.");
                }
        
                if (currentUser.value && currentUser.value.id === emp.id) {
                    currentUser.value.role = emp.role;
                    localStorage.setItem('shiftManagerUser', JSON.stringify(currentUser.value));
                }
                alert(`✅ Successfully updated ${emp.name} to ${emp.role}`);
            } catch (error) { 
                console.error("Role Update Error:", error); 
                alert('Failed to update role in Supabase: ' + error.message); 
                fetchData(); 
            }
        };

        const toggleSchedule = async(emp, day) => {
            emp.schedule[day] = emp.schedule[day] === 'Work' ? 'Rest' : 'Work';
            if (day === currentDayName.value) {
                if (emp.schedule[day] === 'Work' && ['Rest Day', 'Absent', 'Leave'].includes(emp.currentStatus)) emp.currentStatus = 'Present';
                else if (emp.schedule[day] === 'Rest' && emp.currentStatus === 'Present') {
                    if (emp.busy) { alert("Mark task done first."); emp.schedule[day] = 'Work'; return; }
                    emp.currentStatus = 'Rest Day';
                }
            }
            try { 
                const { data, error } = await supabaseClient.from('employees')
                    .update({ schedule: emp.schedule })
                    .eq('id', emp.id)
                    .select(); 
                    
                if (error) throw error;
                if (!data || data.length === 0) throw new Error("Update blocked by database.");
            } catch (error) { 
                console.error(error); 
                alert("Failed to update schedule: " + error.message);
                fetchData(); 
            }
        };

        const deployBreak = (timeLabel, groupName) => {
            if (timeLabel.includes('12:00 AM')) {
                deployed12BreakGroup.value = groupName;
                localStorage.setItem('deployed12BreakGroup', groupName);
            } else if (timeLabel.includes('1:00 AM')) {
                deployed1BreakGroup.value = groupName;
                localStorage.setItem('deployed1BreakGroup', groupName);
            }
            
            alert(`✅ Break Scheduled!\n\nGroup ${groupName} will automatically go on their break when the clock hits ${timeLabel}. They remain available for tasks until then.`);
        };

        const clearAllBreaks = () => { 
            employees.value.forEach(emp => {
                endBreak(emp);
                emp.last12BreakDate = null;
                emp.last1BreakDate = null;
            }); 
            
            deployed12BreakGroup.value = null;
            deployed1BreakGroup.value = null;
            localStorage.removeItem('deployed12BreakGroup');
            localStorage.removeItem('deployed1BreakGroup');
            
            group12BreakState.value = { date: '', started: false, ended: false };
            group1BreakState.value = { date: '', started: false, ended: false };
            saveGroupBreakState();
            
            saveBreaksState(); 
            alert("✅ All active and scheduled breaks have been cleared.");
        };

        // --- 8. ASSIGNMENT & CORE LOGIC ---
        const updateTime = () => {
            const now = new Date(); const hours = now.getHours();
            currentTime.value = `${hours.toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}`;
            if (hours >= 21 || hours < 0) { activeGroups.value = ["A1", "A2"]; } else if (hours === 0) { activeGroups.value = ["A1"]; } else if (hours === 1) { activeGroups.value = ["A2"]; } else { activeGroups.value = ["A1", "A2"]; }
            
            const newDayName = getShiftDayName();
            if (currentDayName.value && currentDayName.value !== newDayName) {
                currentDayName.value = newDayName;
            }
        };

        const getEmpPriorityScore = (emp) => {
            const todayIdx = daysOfWeek.indexOf(currentDayName.value);
            if (todayIdx === -1) return 0;
            const yesterday = daysOfWeek[(todayIdx - 1 + 7) % 7]; const tomorrow = daysOfWeek[(todayIdx + 1) % 7];
            const getStatus = (day) => (emp.schedule?.[day] || '').toString().trim().toLowerCase();
            if (getStatus(currentDayName.value) !== 'work') return 0;
            if (getStatus(yesterday) === 'rest') return 2; 
            if (getStatus(tomorrow) === 'rest') return 1;  
            return 0; 
        };

        const getTrialCount = (emp, taskName) => {
            const todayShift = getShiftDate();
            const perf = performanceData.value.find(p => p.name === emp.name && p.task_name === taskName && p.shift_date === todayShift);
            if (!perf) return 0; 
            let count = 0;
            if (perf.t1_duration && perf.t1_duration !== '0:00:00' && perf.t1_duration !== '-') count++;
            if (perf.t2_duration && perf.t2_duration !== '0:00:00' && perf.t2_duration !== '-') count++;
            if (perf.t3_duration && perf.t3_duration !== '0:00:00' && perf.t3_duration !== '-') count++;
            return count;
        };

        const getEmpPriorityLabel = (emp) => {
            const score = getEmpPriorityScore(emp);
            if (score === 2) return 'Returnee (Galing sa Rest)'; if (score === 1) return 'Pre-Rest (Bago mag Rest)'; return 'Regular Shift';
        };

        const getNeededRoles = (emp, taskName) => {
            const todayShift = getShiftDate();
            const perf = performanceData.value.find(p => p.name === emp.name && p.task_name === taskName && p.shift_date === todayShift) || {};
            const doneRoles = [perf.t1_arm, perf.t2_arm, perf.t3_arm].filter(Boolean);
            return ['Left', 'Right', 'Wingman'].filter(r => !doneRoles.includes(r));
        };

        const shuffle = (array) => {
            for (let i = array.length - 1; i > 0; i--) {
                const j = Math.floor(Math.random() * (i + 1));
                [array[i], array[j]] = [array[j], array[i]];
            } return array;
        };

        const assignTask = async (taskId) => {
            const taskName = tasks.value[taskId].name;
            if (!taskName) { alert("Please select a Task Type before assigning workers."); return; }

            let pool = presentEmployees.value.filter(e => {
                const empGroup = (e.group || '').toString().trim().toUpperCase();
                return !e.busy && !e.isOnBreak && activeGroups.value.includes(empGroup);
            });

            if (pool.length < 3) { alert(`Need 3 Workers. Only ${pool.length} available.`); return; }
            shuffle(pool);

            pool.sort((a, b) => {
                const aIsPOC = (a.role || '').toLowerCase() === 'poc' ? 1 : 0; const bIsPOC = (b.role || '').toLowerCase() === 'poc' ? 1 : 0;
                if (aIsPOC !== bIsPOC) return aIsPOC - bIsPOC;
                const aTrials = getTrialCount(a, taskName); const bTrials = getTrialCount(b, taskName);
                if (aTrials !== bTrials) return aTrials - bTrials; 
                return getEmpPriorityScore(b) - getEmpPriorityScore(a);
            });

            const topThree = pool.slice(0, 3); let availableRoles = ['Left', 'Right', 'Wingman']; let taskWorkers = [];

            for (let worker of topThree) {
                const needs = getNeededRoles(worker, taskName); const perfectMatch = availableRoles.find(r => needs.includes(r));
                if (perfectMatch) { worker.assignedRole = perfectMatch; availableRoles = availableRoles.filter(r => r !== perfectMatch); }
            }

            for (let worker of topThree) {
                if (!worker.assignedRole) worker.assignedRole = availableRoles.shift();
                const dbWorker = employees.value.find(e => e.id === worker.id); dbWorker.busy = true;
                taskWorkers.push({ id: dbWorker.id, name: dbWorker.name, role: worker.assignedRole });
            }
            
            tasks.value[taskId].workers = taskWorkers; 
            tasks.value[taskId].status = 'assigned'; 
            await saveTasksState(); // Sync assignment to DB instantly
        };

        const formatStopwatch = (totalSeconds) => {
            const m = Math.floor(totalSeconds / 60).toString().padStart(2, '0'); const s = (totalSeconds % 60).toString().padStart(2, '0'); return `${m}:${s}`;
        };

        const recordPlug = async (taskId, opIndex) => {
            const task = tasks.value[taskId]; const op = task.operatorLogs[opIndex];
            op.plugs.unshift({ number: op.plugs.length + 1, time: formatStopwatch(task.elapsed) });
            await saveTasksState(); // Sync plug to DB instantly
        };

        const startTask = async (taskId) => {
            const task = tasks.value[taskId]; const now = new Date();
            task.startTime = `${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}`;
            task.status = 'started'; task.elapsed = 0;
            task.operatorLogs = task.workers.filter(w => w.role === 'Left' || w.role === 'Right').map(w => ({ id: w.id, name: w.name, plugs: [] }));
            
            await saveTasksState(); // Sync Start to DB FIRST
            
            // Start local stopwatch
            task.timerInterval = setInterval(() => { task.elapsed++; }, 1000); 
        };

        const cancelTask = async (taskId) => {
            const task = tasks.value[taskId]; 
            if (task.timerInterval) clearInterval(task.timerInterval); 
            task.elapsed = 0;
            task.workers.forEach(w => { const worker = employees.value.find(e => e.id === w.id); if (worker) worker.busy = false; });
            task.workers = []; task.operatorLogs = []; task.status = 'idle'; task.startTime = null; 
            await saveTasksState(); // Sync cancellation to DB
        };

        const completeTask = async (taskId) => {
            const task = tasks.value[taskId]; 
            if (task.timerInterval) clearInterval(task.timerInterval);
            
            const now = new Date(); const endTime = `${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}`;
            const parseSecs = (t) => { if(!t || t==='-' || t==='0:00:00') return 0; let p = t.split(':'); return p.length === 2 ? parseInt(p[0])*60 + parseInt(p[1]) : 0; };
            
            const currentShiftDate = getShiftDate(); let updatesToSave = [];

            for (let w of task.workers) {
                const opLog = task.operatorLogs.find(op => op.id === w.id);
                const plugCount = opLog ? opLog.plugs.length : 0;
                const pastTrials = getTrialCount(w, task.name); const currentTry = pastTrials + 1; 
                let opPerf = performanceData.value.find(p => p.name === w.name && p.task_name === task.name && p.shift_date === currentShiftDate) || {};
                const trialData = { start: task.startTime, end: endTime, duration: formatStopwatch(task.elapsed), plugs: plugCount, arm: w.role };

                const cleanData = {
                    name: w.name, task_name: task.name, shift_date: currentShiftDate,
                    t1_start: currentTry === 1 ? trialData.start : (opPerf.t1_start || null), t1_end: currentTry === 1 ? trialData.end : (opPerf.t1_end || null), t1_duration: currentTry === 1 ? trialData.duration : (opPerf.t1_duration || null), t1_plugs: currentTry === 1 ? trialData.plugs : (opPerf.t1_plugs !== undefined && opPerf.t1_plugs !== null ? parseInt(opPerf.t1_plugs) : null), t1_arm: currentTry === 1 ? trialData.arm : (opPerf.t1_arm || null),
                    t2_start: currentTry === 2 ? trialData.start : (opPerf.t2_start || null), t2_end: currentTry === 2 ? trialData.end : (opPerf.t2_end || null), t2_duration: currentTry === 2 ? trialData.duration : (opPerf.t2_duration || null), t2_plugs: currentTry === 2 ? trialData.plugs : (opPerf.t2_plugs !== undefined && opPerf.t2_plugs !== null ? parseInt(opPerf.t2_plugs) : null), t2_arm: currentTry === 2 ? trialData.arm : (opPerf.t2_arm || null),
                    t3_start: currentTry === 3 ? trialData.start : (opPerf.t3_start || null), t3_end: currentTry === 3 ? trialData.end : (opPerf.t3_end || null), t3_duration: currentTry === 3 ? trialData.duration : (opPerf.t3_duration || null), t3_plugs: currentTry === 3 ? trialData.plugs : (opPerf.t3_plugs !== undefined && opPerf.t3_plugs !== null ? parseInt(opPerf.t3_plugs) : null), t3_arm: currentTry === 3 ? trialData.arm : (opPerf.t3_arm || null),
                };

                cleanData.total_plugs = (cleanData.t1_plugs || 0) + (cleanData.t2_plugs || 0) + (cleanData.t3_plugs || 0);
                cleanData.total_duration = formatStopwatch(parseSecs(cleanData.t1_duration) + parseSecs(cleanData.t2_duration) + parseSecs(cleanData.t3_duration));
                updatesToSave.push(cleanData);
            }

            try {
                const { error } = await supabaseClient.from('performance').upsert(updatesToSave, { onConflict: 'name,task_name,shift_date' });
                if (error) { alert("Database blocked the save:\n\n" + JSON.stringify(error, null, 2)); return; }
            } catch (err) { alert("Failed to connect to Supabase.\n" + err.message); return; }

            task.workers.forEach(w => { const worker = employees.value.find(e => e.id === w.id); if (worker) worker.busy = false; });
            
            // Delete finished task completely from the active board and Supabase
            delete tasks.value[taskId];
            await supabaseClient.from('active_tasks').delete().eq('task_key', taskId);
            
            fetchData(); // Refresh metrics
        };

        const presentEmployees = computed(() => employees.value.filter(emp => emp.currentStatus === 'Present' && (emp.role || '').toLowerCase() !== 'admin'));
        const sortedPresentEmployees = computed(() => {
            let list = presentEmployees.value;
            if (presentSortBy.value === 'name') return [...list].sort((a, b) => a.name.localeCompare(b.name));
            if (presentSortBy.value === 'group') return [...list].sort((a, b) => (a.group || '').localeCompare(b.group || ''));
            return list;
        });
        const awayEmployees = computed(() => employees.value.filter(emp => emp.currentStatus !== 'Present' && (emp.role || '').toLowerCase() !== 'admin'));

        const filteredPerformance = computed(() => {
            if (currentView.value === 'my_performance') { return performanceData.value.filter(p => currentUser.value && p.name === currentUser.value.name && p.shift_date === viewShiftDate.value); }
            return performanceData.value.filter(p => p.task_name === currentPerformanceCategory.value && p.shift_date === viewShiftDate.value);
        });

        onMounted(() => { 
            fetchData(); 
            fetchTasks(); // Load active tasks from the DB instantly
            
            // The Magic Real-time Listener! Listens for changes from OTHER devices.
            supabaseClient
                .channel('active-tasks-sync')
                .on('postgres_changes', { event: '*', schema: 'public', table: 'active_tasks' }, payload => {
                    fetchTasks(); // Re-sync immediately if someone else changes a task
                })
                .subscribe();

            updateTime(); 
            setInterval(updateTime, 60000); 
            setInterval(checkBreaks, 1000); 
        });

        return {
            isLoggedIn, currentUser, isAdmin, isPOC, canOperateTask, loginUsername, loginPassword, loginError, handleLogin, handleLogout,
            currentView, currentTime, currentDayName, activeGroups, employees, performanceData, isLoading, daysOfWeek,
            presentEmployees, sortedPresentEmployees, awayEmployees, presentSortBy, filteredPerformance,
            
            performanceCategories, currentPerformanceCategory, showPerfMenu, viewShiftDate,
            
            tasks, selectedTaskKeys, isAllSelected, addNewTask, removeTask, toggleSelectAll, deleteSelectedTasks, saveTasksState,
            
            assignTask, startTask, cancelTask, completeTask, formatStopwatch, recordPlug, getEmpPriorityLabel,
            
            showAddUserModal, newUser, submitNewUser, deleteUser, saveCredentials,
            manageSortBy, manageSortDesc, toggleManageSort, sortedManageEmployees,
            
            toggleSchedule, scheduleSortBy, scheduleSortDesc, toggleScheduleSort, sortedScheduleEmployees, 
            breakSlot12, breakSlot1, deployBreak, clearAllBreaks, updateRole,
            
            startBreak, endBreak
        };
    }
}).mount('#app');